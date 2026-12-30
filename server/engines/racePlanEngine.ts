/**
 * Periodized AI Race Training Plan Engine (Capacity -> Specificity -> Simulation -> Taper).
 *
 * Faithfully enforces cycling-coach-icu/SKILL.md coaching principles:
 * - Date-checked absolute dates in local timezone (Asia/Shanghai).
 * - Normally 2 quality stimuli/week (deliberately rotated, never fixed "VO2 Tue + Threshold Thu").
 * - Hard weekend group ride/race replaces rather than stacks a planned quality workout.
 * - Progression: Capacity -> Specificity -> Simulation -> Taper (no full race sim in final week).
 * - Matches real workouts from CyclingHub's 1,396-workout catalog + Shimen Mountain specialty library.
 * - Attaches daily nutrition kJ targets (with >=3h long-ride formula rule).
 */
import {
  expandBlocks,
  getBlockPower,
  type ActivityRecord,
  type AiCustomWorkoutSpec,
  type CoachMemoryProfile,
  type DayType,
  type GpxClimbSegment,
  type GpxRouteProfile,
  type GpxSpecialtyRecommendation,
  type HexagonDimensionKey,
  type PlanDayItem,
  type PlanDayQuickAction,
  type PlanPhase,
  type PlanRevisionOp,
  type RacePlanInput,
  type RaceType,
  type TrainingAudit30d,
  type TrainingPlan,
  type WeekdayTrainingRule,
  type WeeklyFreeFocus,
  type Workout,
  type WorkoutBlock,
} from '../../src/types.ts';
import { calculateDailyNutrition } from './nutrition.ts';
import {
  buildWeek1DirectiveWorkout,
  composeGoalSpecificQualityWorkout,
  composeGoalSpecificWeekendWorkout,
  detectBackToBackPreference,
  parseCoachNoteDirectives,
  resolveGoalProfile,
} from './goalWorkoutComposer.ts';
import {
  analyzeWorkoutStructureForNote,
  enrichGpxRecsWithCoachNotes,
  enrichPlanWithCoachNotes,
} from '../../src/utils/coachWorkoutNotes.ts';
import { findBestActivityMatchForWorkout } from '../../src/utils/workoutCompletionMatch.ts';

function toYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  return toYmd(dt);
}

function getIsoWeekday(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return dow === 0 ? 7 : dow; // 1=Mon..7=Sun
}

function getIsoWeekMonday(ymd: string): string {
  const wd = getIsoWeekday(ymd); // 1=Mon..7=Sun
  return addDays(ymd, -(wd - 1));
}

function isIndoorRideActivity(a: ActivityRecord): boolean {
  if (a.sportType === 'VirtualRide') return true;
  if (a.originProvider === 'icu_zwift') return true;
  const name = (a.name || '').toLowerCase();
  return /zwift|mywhoosh|rouvy|trainerroad|wahoo\s*systm|fulgaz|kinomap|onelap|顽鹿|迈金|室内|骑行台|虚拟骑行|virtual|indoor|erg/.test(
    name
  );
}

function describeRideVenue(a: ActivityRecord): '室内骑行' | '户外骑行' {
  return isIndoorRideActivity(a) ? '室内骑行' : '户外骑行';
}

function isHighIntensityTargetDay(day: PlanDayItem): boolean {
  const w = day.workout;
  const cat = (w?.category || '').toLowerCase();
  const tags = (w?.tags || []).map((t) => t.toLowerCase());
  const title = (day.title || '').toLowerCase();
  if (
    cat === 'vo2max' ||
    cat === 'anaerobic' ||
    cat === 'threshold' ||
    cat === 'sprint' ||
    tags.some((t) => ['vo2max', 'anaerobic', 'threshold', 'sprint', 'interval'].includes(t)) ||
    /vo2|rønnestad|ronnestad|阈值|高摄氧|冲刺|无氧|拉扯/.test(title)
  ) {
    return true;
  }
  return (w?.normalized_power_pct ?? 0.82) >= 0.8;
}

/**
 * Sports-science-grounded dynamic workout adjustment evaluator.
 *
 * Replaces an upcoming planned quality session with Z2 recovery ONLY when there is a real
 * physiological fatigue overlap or same-week quality overload:
 *   1) Same-day (`gapDays === 0`): already completed a quality ride today.
 *   2) Back-to-back (`gapDays === 1`, <48h): yesterday's ride produced meaningful quality stress
 *      (respects `allowBackToBack` unless yesterday was a heavy >=160 TSS / >=3h session).
 *   3) Heavy-load 48h protection (`gapDays === 2` ONLY): prior ride was a monster/heavy session
 *      (>=180 TSS, OR >=3.5h & >=145 TSS, OR IF>=0.90 & >=145 TSS) AND the target session is
 *      high intensity. Normal rides with 48h recovery (e.g. TSS 80 Sun -> Tue) NEVER trigger.
 *   4) Same-ISO-week quality quota overflow (`same Mon–Sun week`, `gapDays <= 3`): rider has
 *      already completed >=2 distinct quality rides earlier in the EXACT SAME training week and
 *      the upcoming quality session would push weekly quality load past budget.
 *
 * NEVER triggers across unrelated training weeks (e.g. Sun -> next Sat, 6 days apart) or on
 * stale historical rides (>3 days before `referenceDate`).
 */
export function evaluateDynamicAdjustmentAlert(params: {
  days: PlanDayItem[];
  recentActivities: ActivityRecord[];
  referenceDate: string;
  allowBackToBack?: boolean;
  dismissedAlertKeys?: string[];
}): TrainingPlan['dynamicAdjustmentAlert'] {
  const { days, recentActivities, referenceDate, allowBackToBack = false, dismissedAlertKeys } = params;
  if (!Array.isArray(days) || days.length === 0 || !Array.isArray(recentActivities) || recentActivities.length === 0) {
    return null;
  }

  const dismissed = new Set(Array.isArray(dismissedAlertKeys) ? dismissedAlertKeys : []);
  const maxTargetDate = addDays(referenceDate, 3);

  const candidateTargets = days
    .filter(
      (d) =>
        d.dayType === 'quality' &&
        d.stimulusTag !== 'race_day' &&
        !d.replacedByActivityId &&
        d.date >= referenceDate &&
        d.date <= maxTargetDate
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  if (candidateTargets.length === 0) return null;

  const qualityActivities = recentActivities
    .filter(
      (a) =>
        a &&
        a.countsAsQuality &&
        Array.isArray(a.workBlocks) &&
        a.workBlocks.length > 0 &&
        /^\d{4}-\d{2}-\d{2}$/.test(a.date) &&
        (a.tss >= 55 || a.intensityFactor >= 0.8 || a.movingSec >= 4500)
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.tss - a.tss);

  if (qualityActivities.length === 0) return null;

  for (const targetDay of candidateTargets) {
    const targetWeekMon = getIsoWeekMonday(targetDay.date);

    // Recent activities strictly <= targetDay.date and within 3 days of referenceDate (never stale rides!)
    const nearbyQualities = qualityActivities.filter((a) => {
      const gapToTarget = daysBetween(a.date, targetDay.date);
      const daysBeforeRef = daysBetween(a.date, referenceDate);
      return gapToTarget >= 0 && gapToTarget <= 3 && daysBeforeRef >= -3 && daysBeforeRef <= 3;
    });

    if (nearbyQualities.length === 0) continue;

    const latestAct = nearbyQualities[0];
    const alertKey = `${latestAct.id}:${targetDay.date}`;
    if (dismissed.has(alertKey)) continue;

    const gapDays = daysBetween(latestAct.date, targetDay.date);
    const venue = describeRideVenue(latestAct);
    const clusterSummary = latestAct.workBlocks
      .slice(0, 3)
      .map((b) => `${Math.max(1, Math.round(b.durationSec / 60))}m@${Math.round(b.pctFtp ?? 95)}%`)
      .join(' → ');
    const tssSuffix = latestAct.tss > 0 ? `，TSS ${Math.round(latestAct.tss)}` : '';

    // Rule 1: Same-day duplicate quality ride (gapDays === 0)
    if (gapDays === 0) {
      return {
        activityId: latestAct.id,
        activityName: latestAct.name,
        activityDate: latestAct.date,
        clusterSummary,
        targetReplaceDate: targetDay.date,
        gapDays: 0,
        reasonType: 'same_day',
        suggestedAction: `检测到今日（${latestAct.date}）${venue}「${latestAct.name}」已完成有效质量刺激（${clusterSummary}${tssSuffix}），无需同日叠加第二次高强度，建议将今日的「${targetDay.title}」替换为 60m Z2 轻松恢复课。`,
      };
    }

    // Rule 2: 24h back-to-back quality overlap (gapDays === 1)
    if (gapDays === 1) {
      const qualifies = allowBackToBack
        ? latestAct.tss >= 160 || latestAct.movingSec >= 10800
        : latestAct.tss >= 75 || latestAct.movingSec >= 4500 || latestAct.intensityFactor >= 0.85;
      if (qualifies) {
        return {
          activityId: latestAct.id,
          activityName: latestAct.name,
          activityDate: latestAct.date,
          clusterSummary,
          targetReplaceDate: targetDay.date,
          gapDays: 1,
          reasonType: 'back_to_back',
          suggestedAction: `检测到 ${latestAct.date} ${venue}「${latestAct.name}」刚产生高强度质量刺激（${clusterSummary}${tssSuffix}），与 ${targetDay.date} 的「${targetDay.title}」仅隔 1 天（不足 48h 恢复窗），建议将 ${targetDay.date} 替换为 60m Z2 轻松恢复课，避免背靠背叠加疲劳。`,
        };
      }
    }

    // Rule 3: 48h recovery protection ONLY after an extreme/heavy monster ride (gapDays === 2)
    if (gapDays === 2) {
      const isHeavyMonsterRide =
        latestAct.tss >= 180 ||
        (latestAct.movingSec >= 12600 && latestAct.tss >= 145) ||
        (latestAct.intensityFactor >= 0.9 && latestAct.tss >= 145);
      const isRecentEnough = daysBetween(latestAct.date, referenceDate) <= 2;
      if (isHeavyMonsterRide && isRecentEnough && isHighIntensityTargetDay(targetDay)) {
        const hrsText =
          latestAct.movingSec >= 7200 ? ` / ${(latestAct.movingSec / 3600).toFixed(1)}h` : '';
        return {
          activityId: latestAct.id,
          activityName: latestAct.name,
          activityDate: latestAct.date,
          clusterSummary,
          targetReplaceDate: targetDay.date,
          gapDays: 2,
          reasonType: 'heavy_load_48h',
          suggestedAction: `检测到 ${latestAct.date} ${venue}「${latestAct.name}」属于高负荷大课（${clusterSummary}${tssSuffix}${hrsText}），大负荷后通常需 48–72h 恢复；若双腿仍有沉重感，建议将 ${targetDay.date}（间隔 2 天）的「${targetDay.title}」替换为 60m Z2 轻松恢复课。`,
        };
      }
    }

    // Rule 4: Same ISO Mon–Sun week quality quota overflow (already >= 2 distinct quality days THIS week)
    const sameWeekCompletedDates = new Set(
      qualityActivities
        .filter(
          (a) =>
            a.date < targetDay.date &&
            getIsoWeekMonday(a.date) === targetWeekMon &&
            (a.tss >= 70 || a.intensityFactor >= 0.85)
        )
        .map((a) => a.date)
    );
    const sameWeekPlannedQualityCount = days.filter(
      (d) =>
        getIsoWeekMonday(d.date) === targetWeekMon &&
        d.dayType === 'quality' &&
        d.stimulusTag !== 'race_day'
    ).length;
    const sameWeekLatest = nearbyQualities.find((a) => getIsoWeekMonday(a.date) === targetWeekMon);
    if (
      sameWeekLatest &&
      sameWeekCompletedDates.size >= 2 &&
      (sameWeekCompletedDates.size >= 3 || (!allowBackToBack && sameWeekPlannedQualityCount <= 2))
    ) {
      const swKey = `${sameWeekLatest.id}:${targetDay.date}`;
      if (!dismissed.has(swKey)) {
        const swVenue = describeRideVenue(sameWeekLatest);
        const swCluster = sameWeekLatest.workBlocks
          .slice(0, 3)
          .map((b) => `${Math.max(1, Math.round(b.durationSec / 60))}m@${Math.round(b.pctFtp ?? 95)}%`)
          .join(' → ');
        const swTss = sameWeekLatest.tss > 0 ? `，TSS ${Math.round(sameWeekLatest.tss)}` : '';
        return {
          activityId: sameWeekLatest.id,
          activityName: sameWeekLatest.name,
          activityDate: sameWeekLatest.date,
          clusterSummary: swCluster,
          targetReplaceDate: targetDay.date,
          gapDays: daysBetween(sameWeekLatest.date, targetDay.date),
          reasonType: 'weekly_quota',
          suggestedAction: `本周已累计完成 ${sameWeekCompletedDates.size} 次有效质量刺激（最近一次：${sameWeekLatest.date} ${swVenue}「${sameWeekLatest.name}」，${swCluster}${swTss}），为避免单周高强度超载，建议将 ${targetDay.date} 的「${targetDay.title}」替换为 60m Z2 轻松有氧课。`,
        };
      }
    }
  }

  return null;
}

function daysBetween(startYmd: string, endYmd: string): number {
  const [y1, m1, d1] = startYmd.split('-').map(Number);
  const [y2, m2, d2] = endYmd.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86400000);
}

interface StimulusSlot {
  tag: string;
  label: string;
  purpose: string;
  searchTags: string[];
  minNp: number;
  maxNp: number;
}

const STIMULUS_ROTATION: Record<RaceType, Record<PlanPhase, StimulusSlot[]>> = {
  climb: {
    Capacity: [
      { tag: 'sweetspot', label: '甜区有氧容量', purpose: '提升持续稳态功率与脂肪氧化效率', searchTags: ['sweetspot', 'tempo'], minNp: 0.76, maxNp: 0.87 },
      { tag: 'threshold_climb', label: '爬坡阈值间歇', purpose: '建立 15–20 分钟持续爬坡耐受', searchTags: ['threshold'], minNp: 0.78, maxNp: 0.90 },
    ],
    Specificity: [
      { tag: 'over_under', label: '阈值上下波动 Over-Under', purpose: '应对坡度突变与集团加速拉扯', searchTags: ['threshold', 'sweetspot'], minNp: 0.78, maxNp: 0.92 },
      { tag: 'vo2', label: '爬坡 VO2max 重复', purpose: '抬高有氧天花板，提升陡坡上限', searchTags: ['vo2max'], minNp: 0.78, maxNp: 0.95 },
    ],
    Simulation: [
      { tag: 'climb_sim', label: '长爬坡比赛模拟', purpose: '按目标配速演练补给与后程控心率', searchTags: ['threshold', 'endurance'], minNp: 0.76, maxNp: 0.88 },
      { tag: 'vo2_sharp', label: '短陡坡爆发保持', purpose: '保持高强度响应度', searchTags: ['vo2max', 'anaerobic'], minNp: 0.76, maxNp: 0.92 },
    ],
    Taper: [
      { tag: 'openers', label: '赛前轻激活 Openers', purpose: '降量 45%，保留 3–4 组短唤醒', searchTags: ['tempo', 'interval'], minNp: 0.65, maxNp: 0.78 },
    ],
  },
  gran_fondo: {
    Capacity: [
      { tag: 'tempo', label: '长时节奏巡航 Tempo', purpose: '打造 100km+ 连续巡航能力与经济性', searchTags: ['tempo', 'endurance'], minNp: 0.72, maxNp: 0.83 },
      { tag: 'sweetspot', label: '甜区耐力间歇', purpose: '高效提升有氧阈值与肌糖原利用', searchTags: ['sweetspot'], minNp: 0.76, maxNp: 0.86 },
    ],
    Specificity: [
      { tag: 'over_under', label: '集团跟车 Over-Under', purpose: '适应格兰芬多爬坡加速与平路恢复切换', searchTags: ['threshold', 'sweetspot'], minNp: 0.78, maxNp: 0.90 },
      { tag: 'vo2', label: '丘陵陡坡 VO2', purpose: '确保关键筛选坡不被拉爆', searchTags: ['vo2max'], minNp: 0.78, maxNp: 0.93 },
    ],
    Simulation: [
      { tag: 'fondo_sim', label: '耐力配速 + 后程节奏', purpose: '练习 60–90g/h 碳水补给策略与后程抗衰减', searchTags: ['endurance', 'tempo'], minNp: 0.72, maxNp: 0.84 },
      { tag: 'threshold', label: '稳态阈值维持', purpose: '保持巡航功率不掉档', searchTags: ['threshold'], minNp: 0.78, maxNp: 0.89 },
    ],
    Taper: [
      { tag: 'openers', label: '赛前激活课', purpose: '充分超量恢复同时保持双腿通透', searchTags: ['interval', 'tempo'], minNp: 0.64, maxNp: 0.78 },
    ],
  },
  lake_endurance: {
    Capacity: [
      { tag: 'tempo', label: '平路巡航 Tempo', purpose: '强化气动姿势下的持久稳态输出', searchTags: ['tempo', 'endurance'], minNp: 0.72, maxNp: 0.83 },
      { tag: 'sweetspot', label: '甜区长段巡航', purpose: '抬升巡航均速与抗疲劳能力', searchTags: ['sweetspot'], minNp: 0.77, maxNp: 0.87 },
    ],
    Specificity: [
      { tag: 'threshold', label: '持续阈值 TT 巡航', purpose: '打磨 2×20m / 3×15m 稳态阈值', searchTags: ['threshold'], minNp: 0.80, maxNp: 0.92 },
      { tag: 'over_under', label: '逆风/拉扯 Over-Under', purpose: '适应环湖侧风编队轮换领骑', searchTags: ['threshold', 'interval'], minNp: 0.78, maxNp: 0.90 },
    ],
    Simulation: [
      { tag: 'tt_sim', label: '环湖巡航模拟', purpose: '演练稳态配速与补水补碳节奏', searchTags: ['tempo', 'sweetspot'], minNp: 0.75, maxNp: 0.86 },
      { tag: 'threshold', label: '阈值巩固', purpose: '稳住 FTP 输出感觉', searchTags: ['threshold'], minNp: 0.78, maxNp: 0.89 },
    ],
    Taper: [
      { tag: 'openers', label: '赛前通腿激活', purpose: '减量恢复，保持神经响应', searchTags: ['tempo', 'interval'], minNp: 0.65, maxNp: 0.78 },
    ],
  },
  criterium: {
    Capacity: [
      { tag: 'sweetspot', label: '高速集团底盘', purpose: '提高基础阈值，减少出弯反复加速消耗', searchTags: ['sweetspot', 'threshold'], minNp: 0.76, maxNp: 0.88 },
      { tag: 'microburst', label: '30/15 微间歇拉扯', purpose: '模拟绕圈频繁出弯加速与回血', searchTags: ['vo2max', 'anaerobic'], minNp: 0.78, maxNp: 0.95 },
    ],
    Specificity: [
      { tag: 'anaerobic', label: '无氧拉扯 + 冲刺重复', purpose: '强化 30s–1m 反复出弯拉扯能力', searchTags: ['anaerobic', 'sprint'], minNp: 0.75, maxNp: 0.96 },
      { tag: 'vo2', label: 'VO2max 突围间歇', purpose: '提高高频高强度后继续跟住主集团能力', searchTags: ['vo2max', 'interval'], minNp: 0.80, maxNp: 0.95 },
    ],
    Simulation: [
      { tag: 'crit_sim', label: '绕圈模拟变速课', purpose: '融合阈值底速 + 多次无氧突击 + 终点冲刺', searchTags: ['anaerobic', 'interval'], minNp: 0.78, maxNp: 0.94 },
      { tag: 'sprint', label: '终点冲刺唤醒', purpose: '优化高踏频冲刺爆发', searchTags: ['sprint', 'anaerobic'], minNp: 0.68, maxNp: 0.86 },
    ],
    Taper: [
      { tag: 'openers', label: '赛前冲刺唤醒', purpose: '保持神经肌肉爆发力同时彻底排酸', searchTags: ['sprint', 'interval'], minNp: 0.64, maxNp: 0.78 },
    ],
  },
};

const LIMITER_LABELS: Record<HexagonDimensionKey, string> = {
  sprint: '冲刺爆发 (≤15s)',
  anaerobic: '无氧能力 (30s–1m)',
  vo2max: '最大摄氧 (5m VO2max)',
  threshold: '乳酸阈值 (FTP)',
  durability: '有氧耐久 (长距离抗衰减)',
  climbing: '爬坡专项功重比',
};

const LIMITER_ROTATION: Record<HexagonDimensionKey, Record<PlanPhase, StimulusSlot[]>> = {
  sprint: {
    Capacity: [
      { tag: 'cadence_neuro', label: '高踏频神经招募 + 有氧底盘', purpose: '打通 110+ rpm 神经肌肉协调，稳固甜区底座', searchTags: ['sprint', 'sweetspot', 'interval'], minNp: 0.70, maxNp: 0.84 },
      { tag: 'anaerobic_prep', label: '短间歇无氧预备', purpose: '提升磷酸原系统恢复速率', searchTags: ['anaerobic', 'sprint'], minNp: 0.72, maxNp: 0.88 },
    ],
    Specificity: [
      { tag: 'max_sprint', label: '10–15s 峰值冲刺重复', purpose: '拉高神经肌肉峰值扭矩与坐摇切换效率', searchTags: ['sprint', 'anaerobic'], minNp: 0.68, maxNp: 0.86 },
      { tag: 'race_finish', label: '阈值巡航后冲刺开火', purpose: '模拟集团高速带冲后的末端爆发力', searchTags: ['sprint', 'threshold'], minNp: 0.76, maxNp: 0.90 },
    ],
    Simulation: [
      { tag: 'leadout_sim', label: '带冲 + 终点冲刺转化', purpose: '在高功率底速下保持最后 15s 不掉速', searchTags: ['sprint', 'anaerobic'], minNp: 0.72, maxNp: 0.89 },
      { tag: 'sweetspot_keep', label: '甜区有氧巩固', purpose: '维持有氧阈值不因短冲训练下滑', searchTags: ['sweetspot', 'tempo'], minNp: 0.75, maxNp: 0.85 },
    ],
    Taper: [
      { tag: 'openers', label: '复测前神经唤醒', purpose: '降量排酸，保留 3 组 8s 高踏频唤醒', searchTags: ['sprint', 'interval'], minNp: 0.62, maxNp: 0.76 },
    ],
  },
  anaerobic: {
    Capacity: [
      { tag: 'sweetspot_base', label: '甜区乳酸清除底座', purpose: '提升有氧清酸速率，支撑高频无氧拉扯', searchTags: ['sweetspot', 'threshold'], minNp: 0.76, maxNp: 0.87 },
      { tag: 'microburst_30_15', label: '30/15 变速间歇', purpose: '建立无氧与有氧交替供能耐受', searchTags: ['anaerobic', 'vo2max'], minNp: 0.76, maxNp: 0.92 },
    ],
    Specificity: [
      { tag: 'anaerobic_1m', label: '45s–1m 无氧容量攻坚', purpose: '突破 W′ 无氧做功储备与高乳酸耐受', searchTags: ['anaerobic'], minNp: 0.76, maxNp: 0.95 },
      { tag: 'over_under_surge', label: '突击拉扯 + 阈值回血', purpose: '强化攻击后不退回 Z1 直接在阈值恢复的能力', searchTags: ['anaerobic', 'threshold'], minNp: 0.78, maxNp: 0.93 },
    ],
    Simulation: [
      { tag: 'attack_sim', label: '连续突围模拟课', purpose: '检验多轮 1m 高功率输出抗衰减表现', searchTags: ['anaerobic', 'vo2max'], minNp: 0.78, maxNp: 0.94 },
      { tag: 'tempo_flush', label: '节奏有氧稳固', purpose: '巩固有氧代谢底盘', searchTags: ['tempo', 'sweetspot'], minNp: 0.74, maxNp: 0.84 },
    ],
    Taper: [
      { tag: 'openers', label: '复测前轻激活', purpose: '充分超量恢复，迎接 1m / 5m 能力复测', searchTags: ['interval', 'tempo'], minNp: 0.64, maxNp: 0.78 },
    ],
  },
  vo2max: {
    Capacity: [
      { tag: 'sweetspot_cap', label: '甜区每搏输出打底', purpose: '扩大有氧心输出量，为高摄氧阶段蓄力', searchTags: ['sweetspot', 'threshold'], minNp: 0.76, maxNp: 0.88 },
      { tag: 'ronnestad_30_15', label: '30/15 高摄氧微间歇', purpose: '高效拉长 ≥90% VO2max 停留时长', searchTags: ['vo2max', 'interval'], minNp: 0.78, maxNp: 0.94 },
    ],
    Specificity: [
      { tag: 'vo2_classic', label: '4–5m 经典 VO2max 攻坚', purpose: '直接抬升 5 分钟最大有氧功率天花板', searchTags: ['vo2max'], minNp: 0.80, maxNp: 0.96 },
      { tag: 'over_under_vo2', label: '高阈值–VO2 递进间歇', purpose: '打通阈值向最大摄氧过渡区', searchTags: ['vo2max', 'threshold'], minNp: 0.79, maxNp: 0.94 },
    ],
    Simulation: [
      { tag: 'vo2_hold', label: '5m 峰值摄氧巩固', purpose: '强化高踏频高心率下的稳定输出能力', searchTags: ['vo2max'], minNp: 0.78, maxNp: 0.94 },
      { tag: 'threshold_bridge', label: '摄氧天花板向 FTP 转化', purpose: '把抬升的 VO2max 转化为更高可持续阈值', searchTags: ['threshold', 'sweetspot'], minNp: 0.78, maxNp: 0.90 },
    ],
    Taper: [
      { tag: 'openers', label: '复测前通腿唤醒', purpose: '降低疲劳指数，保持心肺敏锐响应', searchTags: ['tempo', 'interval'], minNp: 0.64, maxNp: 0.78 },
    ],
  },
  threshold: {
    Capacity: [
      { tag: 'sweetspot_prog', label: '甜区 Time-in-Zone 延展', purpose: '从 3×12m 渐进扩展甜区持续时长，抬升乳酸稳态', searchTags: ['sweetspot'], minNp: 0.77, maxNp: 0.87 },
      { tag: 'tempo_cruise', label: '长时节奏稳态巡航', purpose: '提升肌糖原效率与持续踏频稳定性', searchTags: ['tempo', 'sweetspot'], minNp: 0.74, maxNp: 0.84 },
    ],
    Specificity: [
      { tag: 'over_under', label: 'Over-Under 乳酸穿梭攻坚', purpose: '强化 92%↔105% FTP 波动下的乳酸再利用率', searchTags: ['threshold', 'sweetspot'], minNp: 0.80, maxNp: 0.92 },
      { tag: 'threshold_blocks', label: '2×20m / 3×15m 稳态阈值', purpose: '直接推高 CP20–CP60 可持续功能阈值功率', searchTags: ['threshold'], minNp: 0.80, maxNp: 0.92 },
    ],
    Simulation: [
      { tag: 'tte_extend', label: 'FTP 持续耐受延展 (TTE)', purpose: '延长 95–100% FTP 连续不掉瓦时长', searchTags: ['threshold'], minNp: 0.80, maxNp: 0.93 },
      { tag: 'vo2_ceiling', label: '短组 VO2max 破顶刺激', purpose: '用轻度摄氧刺激打开阈值上升空间', searchTags: ['vo2max', 'threshold'], minNp: 0.78, maxNp: 0.93 },
    ],
    Taper: [
      { tag: 'openers', label: 'eFTP 复测前轻激活', purpose: '排空累积疲劳，准备验收新阈值', searchTags: ['tempo', 'interval'], minNp: 0.64, maxNp: 0.78 },
    ],
  },
  durability: {
    Capacity: [
      { tag: 'aerobic_tempo', label: '长时 Z2–Z3 有氧效率课', purpose: '增加线粒体密度，压低长骑心率漂移解耦率', searchTags: ['endurance', 'tempo'], minNp: 0.70, maxNp: 0.82 },
      { tag: 'sweetspot_dur', label: '长间歇甜区耐力', purpose: '强化高做功千焦下的糖脂混合供能', searchTags: ['sweetspot', 'tempo'], minNp: 0.76, maxNp: 0.86 },
    ],
    Specificity: [
      { tag: 'late_sweetspot', label: '疲劳后末段甜区攻坚', purpose: '专治 2h / 1500kJ 之后功率大幅衰减', searchTags: ['sweetspot', 'endurance'], minNp: 0.75, maxNp: 0.87 },
      { tag: 'sustained_thr', label: '长段稳态阈值耐受', purpose: '拉平 CP20 到 CP60 的功率衰减斜率', searchTags: ['threshold', 'tempo'], minNp: 0.78, maxNp: 0.89 },
    ],
    Simulation: [
      { tag: 'durability_sim', label: '高千焦抗衰减转化课', purpose: '演练每小时 60–90g 补碳与后半程零掉瓦输出', searchTags: ['tempo', 'sweetspot', 'endurance'], minNp: 0.74, maxNp: 0.86 },
      { tag: 'over_under_hold', label: '阈值保持巩固', purpose: '兼顾巡航速度与心率稳定度', searchTags: ['threshold', 'sweetspot'], minNp: 0.78, maxNp: 0.89 },
    ],
    Taper: [
      { tag: 'openers', label: '恢复周轻度唤醒', purpose: '充分补满肌糖原，超量恢复有氧耐力', searchTags: ['endurance', 'tempo'], minNp: 0.62, maxNp: 0.75 },
    ],
  },
  climbing: {
    Capacity: [
      { tag: 'low_cad_ss', label: '65–75rpm 低踏频爬坡甜区', purpose: '强化爬坡股四头肌/臀肌扭矩耐力与死点圆滑度', searchTags: ['sweetspot', 'tempo'], minNp: 0.76, maxNp: 0.87 },
      { tag: 'climb_thr', label: '持续爬坡阈值间歇', purpose: '提升 12–20m 长坡功重比输出稳定性', searchTags: ['threshold'], minNp: 0.79, maxNp: 0.91 },
    ],
    Specificity: [
      { tag: 'grade_over_under', label: '坡度变化 Over-Under', purpose: '适应缓坡坐踩与陡坡变节奏摇车切换', searchTags: ['threshold', 'sweetspot'], minNp: 0.80, maxNp: 0.92 },
      { tag: 'steep_vo2', label: '陡坡 3–5m VO2max 攻坚', purpose: '突破 8–12% 陡坡有氧功重比瓶颈', searchTags: ['vo2max'], minNp: 0.80, maxNp: 0.95 },
    ],
    Simulation: [
      { tag: 'mountain_sim', label: '多坡连续爬升转化', purpose: '模拟前序消耗后决胜长坡不掉功率', searchTags: ['threshold', 'sweetspot'], minNp: 0.78, maxNp: 0.90 },
      { tag: 'vo2_punch', label: '坡顶冲刺保持', purpose: '巩固坡顶加速过坡能力', searchTags: ['vo2max', 'anaerobic'], minNp: 0.77, maxNp: 0.92 },
    ],
    Taper: [
      { tag: 'openers', label: '爬坡复测前轻激活', purpose: '降量恢复腿部张力，准备爬坡 PR 验收', searchTags: ['tempo', 'interval'], minNp: 0.64, maxNp: 0.78 },
    ],
  },
};

function buildMilestoneRetestWorkout(): Workout {
  return {
    id: `ai_retest_cp5_cp20`,
    name: '阶段能力复测｜5m VO2 + 20m 阈值验收课',
    description: '标准双锚点连续时间窗验收：充分热身后完成 5 分钟全力稳态与 20 分钟全力稳态，自动刷新 eFTP 与六维雷达分位。',
    category: 'threshold',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: ['threshold', 'vo2max'],
    author: 'CyclingHub AI',
    duration_seconds: 3600,
    normalized_power_pct: 0.89,
    blocks: [
      { type: 'Warmup', duration: 720, powerLow: 0.50, powerHigh: 0.75 },
      { type: 'SteadyState', duration: 180, power: 0.55 },
      { type: 'SteadyState', duration: 300, power: 1.12, cadence: 92 },
      { type: 'SteadyState', duration: 600, power: 0.52 },
      { type: 'SteadyState', duration: 1200, power: 1.02, cadence: 88 },
      { type: 'Cooldown', duration: 600, powerLow: 0.60, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
}

function matchWorkoutFromCatalog(
  catalog: Workout[],
  targetDurationSec: number,
  slot: { searchTags: string[]; minNp: number; maxNp: number },
  usedIds: Set<string>,
  options?: { minDurationSec?: number; maxDurationSec?: number; fallback?: () => Workout; varietySeed?: number }
): Workout {
  const minDur = options?.minDurationSec ?? 1800;
  const maxDur = options?.maxDurationSec ?? 21600;
  const scored: Array<{ w: Workout; score: number }> = [];

  for (const w of catalog) {
    if (w.duration_seconds < minDur || w.duration_seconds > maxDur) continue;
    const tagSet = new Set([...(w.tags || []), w.category]);
    const tagHits = slot.searchTags.filter((t) => tagSet.has(t)).length;
    if (tagHits === 0) continue;

    const durDiffMin = Math.abs(w.duration_seconds - targetDurationSec) / 60;
    const npFit =
      w.normalized_power_pct >= slot.minNp && w.normalized_power_pct <= slot.maxNp
        ? 30
        : -Math.abs(w.normalized_power_pct - (slot.minNp + slot.maxNp) / 2) * 110;
    const repeatPenalty = usedIds.has(w.id) ? -28 : 0;
    const score = tagHits * 20 + npFit - durDiffMin * 0.55 + repeatPenalty;

    scored.push({ w, score });
  }

  if (scored.length > 0) {
    scored.sort((a, b) => b.score - a.score);
    // When varietySeed is provided, pick among near-top candidates (within 8 pts of best) so different goals don't clone the exact same easy spin
    const bestScore = scored[0].score;
    const topBand = scored.filter((item) => item.score >= bestScore - 8).slice(0, 6);
    const pickIdx =
      typeof options?.varietySeed === 'number' && topBand.length > 1
        ? Math.abs(Math.round(options.varietySeed)) % topBand.length
        : 0;
    const chosen = topBand[pickIdx].w;
    usedIds.add(chosen.id);
    return chosen;
  }

  if (options?.fallback) {
    return options.fallback();
  }

  // Fallback synthetic clean %FTP workout if catalog subset misses
  const dur = Math.max(2700, Math.min(7200, Math.round(targetDurationSec / 300) * 300));
  const mainDur = Math.max(1200, dur - 1200);
  const targetPct = Math.round(((slot.minNp + slot.maxNp) / 2) * 100) / 100;
  return {
    id: `ai_synth_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: `专属定制｜${Math.round(dur / 60)}m ${Math.round(targetPct * 100)}% 稳态`,
    description: '由 CyclingHub 私教按目标配速生成的原生 %FTP 课表。',
    category: 'custom',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: slot.searchTags,
    author: 'CyclingHub AI',
    duration_seconds: dur,
    normalized_power_pct: targetPct,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.68 },
      { type: 'SteadyState', duration: mainDur, power: targetPct },
      { type: 'Cooldown', duration: 600, powerLow: 0.65, powerHigh: 0.48 },
    ],
    raw_zwo_file: '',
  };
}

function buildLongEnduranceWorkout(durationSec: number, phase: PlanPhase): Workout {
  const dur = Math.max(5400, Math.round(durationSec / 600) * 600);
  const warm = 900;
  const cool = 600;
  const main = Math.max(3600, dur - warm - cool);
  const mainPower = phase === 'Taper' ? 0.64 : phase === 'Simulation' ? 0.72 : 0.68;
  return {
    id: `ai_endurance_${dur}_${phase.toLowerCase()}`,
    name: `长距离有氧耐力｜${(dur / 3600).toFixed(1)}h Z2${phase === 'Simulation' ? '+后程节奏' : ''}`,
    description: `稳定有氧打底（${Math.round(mainPower * 100)}% FTP），练习补水与每小时 60–90g 碳水补给。`,
    category: 'endurance',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: ['endurance', '耐力'],
    author: 'CyclingHub AI',
    duration_seconds: dur,
    normalized_power_pct: mainPower,
    blocks: [
      { type: 'Warmup', duration: warm, powerLow: 0.5, powerHigh: 0.65 },
      ...(phase === 'Simulation' && main >= 5400
        ? [
            { type: 'SteadyState', duration: main - 1800, power: 0.68 },
            { type: 'SteadyState', duration: 1800, power: 0.82 },
          ]
        : [{ type: 'SteadyState', duration: main, power: mainPower }]),
      { type: 'Cooldown', duration: cool, powerLow: 0.65, powerHigh: 0.5 },
    ],
    raw_zwo_file: '',
  };
}

function buildEasyRecoveryWorkout(durationSec: number): Workout {
  const dur = Math.max(2400, Math.min(8100, Math.round(durationSec / 300) * 300));
  const isExtendedZ2 = dur >= 5400;
  const pow = isExtendedZ2 ? 0.63 : 0.6;
  return {
    id: `ai_easy_${dur}`,
    name: isExtendedZ2
      ? `稳态低心率有氧巡航｜${Math.round(dur / 60)}m (@63% Z2)`
      : `轻松有氧 / 主动恢复｜${Math.round(dur / 60)}m`,
    description: isExtendedZ2
      ? '贴合你日常有氧时长习惯安排低心率稳态 Z2 巡航（88–92 rpm），夯实有氧底座且不叠加神经疲劳。'
      : '保持高踏频（88–95 rpm）轻松骑行，促进血液循环排酸，不拉高心率。',
    category: isExtendedZ2 ? 'endurance' : 'recovery',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: isExtendedZ2 ? ['endurance', 'recovery'] : ['recovery', 'endurance'],
    author: 'CyclingHub AI',
    duration_seconds: dur,
    normalized_power_pct: isExtendedZ2 ? 0.62 : 0.58,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.48, powerHigh: pow },
      { type: 'SteadyState', duration: Math.max(1200, dur - 1200), power: pow, cadence: 90 },
      { type: 'Cooldown', duration: 600, powerLow: pow, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
}

/**
 * Textbook 40-minute pre-race / pre-retest openers (赛前开腿激活):
 * 12m Z1–Z2 warmup + 4m light spin + 3×(1m @96% high-cadence wake-up / 2m @54% spin) + 3m @84% race feeler + 4m spin + 8m cooldown.
 * Keeps TSS ~29 and preserves full muscle glycogen while sharpening neuromuscular readiness.
 */
function buildPreRaceOpenersWorkout(isRetest: boolean): Workout {
  const titlePrefix = isRetest ? '复测前开腿激活' : '赛前开腿激活';
  return {
    id: `ai_prerace_openers_${isRetest ? 'retest' : 'race'}`,
    name: `${titlePrefix} · 40m 轻巡航 + 3×1m 唤醒`,
    description: `${titlePrefix}：全程严控 40 分钟、低负荷不透支糖原，通过 3×1m 轻快高踏频唤醒与 1 段 3m 节奏试探激活神经募集，让双腿满电进入明日正赛。`,
    category: 'recovery',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: ['recovery', 'openers'],
    author: 'CyclingHub AI',
    duration_seconds: 2400,
    normalized_power_pct: 0.68,
    blocks: [
      { type: 'Warmup', duration: 720, powerLow: 0.48, powerHigh: 0.65, cadence: 90 },
      { type: 'SteadyState', duration: 240, power: 0.66, cadence: 92 },
      { type: 'SteadyState', duration: 60, power: 0.96, cadence: 100, groupId: 'prerace_openers_3x', repeat: 3 },
      { type: 'SteadyState', duration: 120, power: 0.54, cadence: 88, groupId: 'prerace_openers_3x', repeat: 3 },
      { type: 'SteadyState', duration: 180, power: 0.84, cadence: 90 },
      { type: 'SteadyState', duration: 240, power: 0.58, cadence: 90 },
      { type: 'Cooldown', duration: 480, powerLow: 0.58, powerHigh: 0.45, cadence: 88 },
    ],
    raw_zwo_file: '',
  };
}

function normalizePowerFraction(raw: unknown, fallback: number, min = 0.42, max = 2.1): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  const frac = n > 3 ? n / 100 : n;
  return Math.round(Math.max(min, Math.min(max, frac)) * 100) / 100;
}

function normalizeBlockDurationSec(secRaw: unknown, minRaw: unknown, fallbackSec: number, minSec = 10, maxSec = 14400): number {
  const s = Number(secRaw);
  const m = Number(minRaw);
  let val = fallbackSec;
  if (Number.isFinite(s) && s > 0) val = s;
  else if (Number.isFinite(m) && m > 0) val = m * 60;
  return Math.round(Math.max(minSec, Math.min(maxSec, val)));
}

/**
 * Resolves flexible duration aliases emitted by LLMs (e.g. `duration`, `durationSeconds`, `durationMinutes`,
 * `onDuration`, `onDurationSec`, `onDurationMin`, etc.).
 * Ambiguous bare `duration`/`onDuration`: values <= 25 for interval work/steady blocks that are typically minutes
 * (when power < 1.35) are interpreted as minutes unless explicitly suffixed with Sec/Seconds.
 */
function resolveFlexibleDurationSec(
  raw: Record<string, any>,
  opts: {
    secKeys: string[];
    minKeys: string[];
    ambiguousKeys?: string[];
    fallbackSec: number;
    minSec: number;
    maxSec: number;
    smallThresholdAsMinutes?: number;
  }
): number {
  for (const k of opts.secKeys) {
    const v = Number(raw[k]);
    if (Number.isFinite(v) && v > 0) {
      return Math.round(Math.max(opts.minSec, Math.min(opts.maxSec, v)));
    }
  }
  for (const k of opts.minKeys) {
    const v = Number(raw[k]);
    if (Number.isFinite(v) && v > 0) {
      return Math.round(Math.max(opts.minSec, Math.min(opts.maxSec, v * 60)));
    }
  }
  for (const k of opts.ambiguousKeys || []) {
    const v = Number(raw[k]);
    if (Number.isFinite(v) && v > 0) {
      const asMinCutoff = opts.smallThresholdAsMinutes ?? 0;
      const secs = asMinCutoff > 0 && v <= asMinCutoff ? v * 60 : v;
      return Math.round(Math.max(opts.minSec, Math.min(opts.maxSec, secs)));
    }
  }
  return opts.fallbackSec;
}

/**
 * Reconciles an AI-authored workout title against its ACTUAL compiled blocks so title specs
 * (duration, NxM intervals, @XX% FTP, watts) can NEVER contradict the rendered bar chart or coach notes.
 */
export function reconcileWorkoutTitleWithBlocks(workout: Workout): string {
  const rawName = String(workout.name || '专属定制课表').trim();
  const actualMin = Math.round((workout.duration_seconds || 0) / 60);
  if (actualMin <= 0 || !workout.blocks || workout.blocks.length === 0) return rawName;

  const struct = analyzeWorkoutStructureForNote(workout, 200);
  const actualMaxPct = Math.round(struct.maxWorkPow * 100);
  const actualNpPct = Math.round((workout.normalized_power_pct || 0.65) * 100);

  let hasConflict = false;

  // 1. Check explicit total duration claim (e.g. "120m", "2.5h") when not part of NxM interval or multi-part "+" formula
  const hasCompoundPlus = /\+/.test(rawName);
  const strippedIntervals = rawName
    .replace(/\d+\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:m|min|分钟|s|秒)/gi, '')
    .replace(/\d{1,3}\s*(?:m|min|分钟)\s*(?:预消耗|Z[123]|热身|主课|有氧)/gi, '');
  const durMinMatch = !hasCompoundPlus
    ? strippedIntervals.match(/(?:^|[^\d])(\d{2,3})\s*(?:m|min|分钟)(?!\w)/i)
    : null;
  if (durMinMatch) {
    const claimedMin = Number(durMinMatch[1]);
    if (Number.isFinite(claimedMin) && Math.abs(claimedMin - actualMin) >= Math.max(10, actualMin * 0.25)) {
      hasConflict = true;
    }
  }
  const durHrMatch = strippedIntervals.match(/(\d+(?:\.\d+)?)\s*(?:h|小时)/i);
  if (durHrMatch) {
    const claimedMin = Math.round(Number(durHrMatch[1]) * 60);
    if (Number.isFinite(claimedMin) && Math.abs(claimedMin - actualMin) >= Math.max(15, actualMin * 0.25)) {
      hasConflict = true;
    }
  }

  // 2. Check explicit @XX% FTP claim against actual peak work power / NP
  const pctMatch = rawName.match(/@\s*(\d{2,3})(?:\s*[–—-]\s*(\d{2,3}))?\s*%/);
  if (pctMatch) {
    const claimedLo = Number(pctMatch[1]);
    const claimedHi = pctMatch[2] ? Number(pctMatch[2]) : claimedLo;
    const claimedMid = (claimedLo + claimedHi) / 2;
    const peakDelta = Math.abs(claimedMid - actualMaxPct);
    const npDelta = Math.abs(claimedMid - actualNpPct);
    if (Math.min(peakDelta, npDelta) >= 12) {
      hasConflict = true;
    }
  }

  // 3. Check explicit NxM interval claim (e.g. "3×8m" when actual blocks are 3×4m)
  const intervalMatch = rawName.match(/(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(m|min|分钟)/i);
  if (intervalMatch) {
    const claimedReps = Number(intervalMatch[1]);
    const claimedEachMin = Number(intervalMatch[2]);
    const claimedWorkMin = claimedReps * claimedEachMin;
    const actualWorkMin = Math.round(struct.z3Min + struct.z4Min + struct.z5PlusMin);
    if (claimedWorkMin > actualMin || (actualWorkMin > 0 && Math.abs(claimedWorkMin - actualWorkMin) >= Math.max(6, claimedWorkMin * 0.3))) {
      hasConflict = true;
    }
  }

  if (!hasConflict) return rawName;

  // Keep the descriptive Chinese prefix before separator (｜ / | / ·) and rebuild accurate spec from actual blocks
  const prefix = rawName
    .split(/[｜|·]/)[0]
    .replace(/\d+\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:m|min|分钟|s|秒)/gi, '')
    .replace(/@\s*\d{2,3}(?:\s*[–—-]\s*\d{2,3})?\s*%/g, '')
    .replace(/\(\s*\d+\s*W\s*\)/gi, '')
    .replace(/\d{2,3}\s*(?:m|min|分钟)/gi, '')
    .trim();
  const safePrefix = prefix.length >= 2 ? prefix : '专属定制课';
  const durLabel =
    actualMin >= 90 && actualMin % 30 === 0
      ? `${(actualMin / 60).toFixed(actualMin % 60 === 0 ? 0 : 1)}h`
      : `${actualMin}m`;
  const cadSuffix = struct.dominantCadence ? ` · ${struct.dominantCadence}rpm` : '';
  return `${safePrefix}｜${struct.shortTag} (${durLabel}${cadSuffix})`.slice(0, 52);
}

/**
 * Validates and compiles an AI-authored custom %FTP workout specification into a full
 * CyclingHub Workout object ready for WorkoutBarChart, .ZWO/.FIT export, and Intervals.icu sync.
 * Treats the 956-workout library as a reference rather than a rigid constraint.
 */
export function sanitizeAiCustomWorkout(
  spec: AiCustomWorkoutSpec | null | undefined,
  options?: { idPrefix?: string; fallbackName?: string; targetDurationMin?: number }
): Workout | null {
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.blocks) || spec.blocks.length === 0) {
    return null;
  }

  const compiled: WorkoutBlock[] = [];
  for (const rawItem of spec.blocks.slice(0, 18)) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    // Normalize keys case-insensitively and strip underscores/hyphens so PascalCase Zwift keys
    // (Duration, OnDuration, OnPower, PowerLow, PowerHigh, Cadence, Repeat) and snake_case never fall back to defaults!
    const raw: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawItem as Record<string, any>)) {
      raw[k.toLowerCase().replace(/[_-]/g, '')] = v;
    }
    const tNorm = String(raw.type || raw.kind || raw.blocktype || '').trim().toLowerCase().replace(/[_-]/g, '');
    const cadNum = Number(raw.cadence ?? raw.targetcadence ?? raw.rpm ?? raw.cadencetarget);
    const cadence =
      Number.isFinite(cadNum) && cadNum >= 45 && cadNum <= 130 ? Math.round(cadNum) : undefined;
    const text = typeof raw.text === 'string' && raw.text.trim() ? raw.text.trim().slice(0, 80) : undefined;

    if (tNorm === 'warmup' || tNorm === 'rampup') {
      const duration = resolveFlexibleDurationSec(raw, {
        secKeys: ['durationsec', 'durationseconds', 'seconds', 'sec'],
        minKeys: ['durationmin', 'durationminutes', 'minutes', 'min'],
        ambiguousKeys: ['duration', 'time', 'length'],
        fallbackSec: 600,
        minSec: 180,
        maxSec: 2400,
        smallThresholdAsMinutes: 35,
      });
      const powerLow = normalizePowerFraction(
        raw.powerlowpct ?? raw.powerlow ?? raw.startpowerpct ?? raw.startpower ?? raw.powerstart ?? raw.lowpower ?? raw.frompower,
        0.48,
        0.4,
        0.85
      );
      const powerHigh = normalizePowerFraction(
        raw.powerhighpct ?? raw.powerhigh ?? raw.endpowerpct ?? raw.endpower ?? raw.powerend ?? raw.highpower ?? raw.topower,
        Math.max(0.68, powerLow + 0.14),
        powerLow,
        0.95
      );
      compiled.push({ type: 'Warmup', duration, powerLow, powerHigh, ...(cadence ? { cadence } : {}), ...(text ? { text } : {}) });
    } else if (tNorm === 'cooldown' || tNorm === 'rampdown') {
      const duration = resolveFlexibleDurationSec(raw, {
        secKeys: ['durationsec', 'durationseconds', 'seconds', 'sec'],
        minKeys: ['durationmin', 'durationminutes', 'minutes', 'min'],
        ambiguousKeys: ['duration', 'time', 'length'],
        fallbackSec: 480,
        minSec: 180,
        maxSec: 1800,
        smallThresholdAsMinutes: 30,
      });
      const powerLow = normalizePowerFraction(
        raw.powerlowpct ?? raw.powerlow ?? raw.startpowerpct ?? raw.startpower ?? raw.powerstart ?? raw.highpower ?? raw.frompower,
        0.62,
        0.4,
        0.85
      );
      const powerHigh = normalizePowerFraction(
        raw.powerhighpct ?? raw.powerhigh ?? raw.endpowerpct ?? raw.endpower ?? raw.powerend ?? raw.lowpower ?? raw.topower,
        0.45,
        0.35,
        powerLow
      );
      compiled.push({ type: 'Cooldown', duration, powerLow, powerHigh, ...(cadence ? { cadence } : {}), ...(text ? { text } : {}) });
    } else if (tNorm === 'intervalst' || tNorm === 'intervals' || tNorm === 'interval' || tNorm === 'repeat') {
      const repeat = Math.max(
        1,
        Math.min(20, Math.round(Number(raw.repeat ?? raw.reps ?? raw.sets ?? raw.count ?? raw.intervals) || 3))
      );
      const onPower = normalizePowerFraction(
        raw.onpowerpct ?? raw.onpower ?? raw.powerpct ?? raw.power ?? raw.workpowerpct ?? raw.workpower ?? raw.intensity ?? raw.targetpower ?? raw.highpower,
        0.92,
        0.55,
        2.2
      );
      const offPower = normalizePowerFraction(
        raw.offpowerpct ?? raw.offpower ?? raw.restpowerpct ?? raw.restpower ?? raw.recoverypowerpct ?? raw.recoverypower ?? raw.lowpower,
        0.56,
        0.4,
        0.88
      );
      let onDuration = resolveFlexibleDurationSec(raw, {
        secKeys: ['onsec', 'onseconds', 'ondurationsec', 'ondurationseconds', 'worksec', 'workseconds'],
        minKeys: ['onmin', 'onminutes', 'ondurationmin', 'ondurationminutes', 'workmin', 'workminutes'],
        ambiguousKeys: ['onduration', 'workduration', 'duration', 'work'],
        fallbackSec: 240,
        minSec: 10,
        maxSec: 2400,
        smallThresholdAsMinutes: onPower >= 1.35 ? 0 : 25,
      });
      // Physiological Plausibility Cap: prevent humanly-impossible intervals (e.g. "3×8m @110% VO2max" = 24m Z5!)
      if (onPower >= 1.45) {
        onDuration = Math.min(onDuration, 30);
      } else if (onPower >= 1.22) {
        onDuration = Math.min(onDuration, 120);
      } else if (onPower >= 1.07) {
        onDuration = Math.min(onDuration, 300);
        if (repeat * onDuration > 1200) {
          onDuration = Math.max(120, Math.floor(1080 / repeat / 30) * 30);
        }
      }
      const offDuration = resolveFlexibleDurationSec(raw, {
        secKeys: ['offsec', 'offseconds', 'offdurationsec', 'offdurationseconds', 'restsec', 'restseconds', 'recoverysec'],
        minKeys: ['offmin', 'offminutes', 'offdurationmin', 'offdurationminutes', 'restmin', 'restminutes', 'recoverymin'],
        ambiguousKeys: ['offduration', 'restduration', 'recoveryduration', 'rest'],
        fallbackSec: 180,
        minSec: 0,
        maxSec: 1200,
        smallThresholdAsMinutes: 15,
      });
      const gid = `ai_grp_${compiled.length}_${Math.random().toString(36).slice(2, 6)}`;
      compiled.push({
        type: 'SteadyState',
        duration: onDuration,
        power: onPower,
        ...(cadence ? { cadence } : {}),
        repeat,
        groupId: gid,
      });
      if (offDuration > 0) {
        compiled.push({
          type: 'SteadyState',
          duration: offDuration,
          power: offPower,
          repeat,
          groupId: gid,
        });
      }
    } else if (tNorm === 'steadystate' || tNorm === 'steady' || tNorm === 'cruise' || tNorm === 'main' || tNorm === 'recovery' || tNorm === 'endurance') {
      const duration = resolveFlexibleDurationSec(raw, {
        secKeys: ['durationsec', 'durationseconds', 'seconds', 'sec'],
        minKeys: ['durationmin', 'durationminutes', 'minutes', 'min'],
        ambiguousKeys: ['duration', 'time', 'length'],
        fallbackSec: 600,
        minSec: 30,
        maxSec: 18000,
        smallThresholdAsMinutes: 240,
      });
      const lowP = raw.powerlowpct ?? raw.powerlow;
      const highP = raw.powerhighpct ?? raw.powerhigh;
      const rangeAvg =
        lowP !== undefined && highP !== undefined
          ? (normalizePowerFraction(lowP, 0.62) + normalizePowerFraction(highP, 0.68)) / 2
          : undefined;
      const power = normalizePowerFraction(
        raw.powerpct ?? raw.power ?? rangeAvg ?? raw.onpowerpct ?? raw.onpower ?? raw.ftppct ?? raw.intensity ?? raw.targetpower,
        0.72,
        0.42,
        1.8
      );
      compiled.push({
        type: 'SteadyState',
        duration,
        power,
        ...(cadence ? { cadence } : {}),
      });
    }
  }

  if (compiled.length === 0) return null;

  // Ensure physiological warmup & cooldown guardrails if AI only returned main sets
  if (compiled[0].type !== 'Warmup' && (compiled[0].type !== 'SteadyState' || (compiled[0].power || 0) > 0.7)) {
    compiled.unshift({ type: 'Warmup', duration: 480, powerLow: 0.48, powerHigh: 0.7 });
  }
  const lastBlock = compiled[compiled.length - 1];
  if (lastBlock.type !== 'Cooldown' && (lastBlock.type !== 'SteadyState' || (lastBlock.power || 0) > 0.68)) {
    compiled.push({ type: 'Cooldown', duration: 360, powerLow: 0.6, powerHigh: 0.45 });
  }

  // Enforce >=25m physiological floor & honor explicit user targetDurationMin (e.g. "60 分钟 30/15s VO2max" when LLM only emitted 1 short micro-set!)
  const desiredSec = options?.targetDurationMin
    ? Math.max(1500, Math.min(18000, Math.round(options.targetDurationMin * 60)))
    : null;
  const minFloorSec = desiredSec ? Math.max(1500, Math.round(desiredSec * 0.85)) : 1500;
  let preSec = expandBlocks(compiled).reduce((s, b) => s + (b.duration || 0), 0);

  if (preSec >= 480 && preSec < minFloorSec) {
    const targetFillSec = desiredSec || 1800;
    // If LLM emitted a tiny single micro-interval set (<8m total group time), add 1-2 more sets with 4m Z1 set recovery
    const firstGrpId = compiled.find((b) => Boolean(b.groupId))?.groupId;
    if (firstGrpId) {
      const grpBlocks = compiled.filter((b) => b.groupId === firstGrpId);
      const grpSec = expandBlocks(grpBlocks).reduce((s, b) => s + (b.duration || 0), 0);
      let addedSets = 0;
      while (grpSec >= 120 && grpSec <= 540 && preSec + grpSec + 240 <= targetFillSec && addedSets < 2) {
        addedSets++;
        const nextGid = `${firstGrpId}_s${addedSets + 1}`;
        const clonedSet: WorkoutBlock[] = [
          { type: 'SteadyState', duration: 240, power: 0.54, cadence: 88 },
          ...grpBlocks.map((b) => ({ ...b, groupId: nextGid })),
        ];
        const insertAt = compiled[compiled.length - 1]?.type === 'Cooldown' ? compiled.length - 1 : compiled.length;
        compiled.splice(insertAt, 0, ...clonedSet);
        preSec = expandBlocks(compiled).reduce((s, b) => s + (b.duration || 0), 0);
      }
    }
    if (preSec < minFloorSec) {
      const padSec = Math.max(300, Math.round((targetFillSec - preSec) / 60) * 60);
      const insertAt = compiled[compiled.length - 1]?.type === 'Cooldown' ? compiled.length - 1 : compiled.length;
      compiled.splice(insertAt, 0, {
        type: 'SteadyState',
        duration: padSec,
        power: 0.65,
        cadence: 90,
      });
    }
  } else if (desiredSec && preSec > desiredSec + 600) {
    const ratio = Math.max(0.6, desiredSec / preSec);
    for (const b of compiled) {
      if (b.type === 'Warmup' || b.type === 'Cooldown' || (!b.groupId && b.duration >= 900)) {
        b.duration = Math.max(240, Math.round((b.duration * ratio) / 60) * 60);
      }
    }
  }

  const expanded = expandBlocks(compiled);
  let totalSec = 0;
  let weightedPow4 = 0;
  let peakBlockPow = 0;
  for (const b of expanded) {
    const d = b.duration || 0;
    const p = getBlockPower(b);
    totalSec += d;
    weightedPow4 += d * Math.pow(p, 4);
    peakBlockPow = Math.max(peakBlockPow, p);
  }

  if (totalSec < 900 || totalSec > 25200) return null;
  const npPct = Math.round(Math.pow(weightedPow4 / Math.max(1, totalSec), 0.25) * 100) / 100;

  const validCats = new Set(['recovery', 'endurance', 'tempo', 'sweetspot', 'threshold', 'vo2max', 'anaerobic', 'sprint']);
  const inferredCat =
    spec.category && validCats.has(spec.category)
      ? spec.category
      : peakBlockPow >= 1.35
        ? 'sprint'
        : peakBlockPow >= 1.2
          ? 'anaerobic'
          : peakBlockPow >= 1.06
            ? 'vo2max'
            : peakBlockPow >= 0.94
              ? 'threshold'
              : peakBlockPow >= 0.84
                ? 'sweetspot'
                : npPct >= 0.72
                  ? 'tempo'
                  : npPct <= 0.62
                    ? 'recovery'
                    : 'endurance';

  const rawName = String(spec.name || options?.fallbackName || '专属定制课表').trim().slice(0, 48);
  const cleanTags = Array.isArray(spec.tags)
    ? Array.from(new Set(spec.tags.map((x) => String(x).trim()).filter(Boolean))).slice(0, 5)
    : [inferredCat];
  if (!cleanTags.includes(inferredCat)) cleanTags.unshift(inferredCat);

  const prefix = options?.idPrefix || 'ai_custom';
  const built: Workout = {
    id: `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: rawName,
    description:
      typeof spec.description === 'string' && spec.description.trim()
        ? spec.description.trim().slice(0, 220)
        : `由 CyclingHub 私教按你的具体训练需求原创编排的原生 %FTP 课表（${Math.round(totalSec / 60)}m · NP ${Math.round(npPct * 100)}% FTP）。`,
    category: inferredCat,
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: cleanTags,
    author: 'CyclingHub AI',
    duration_seconds: totalSec,
    normalized_power_pct: npPct,
    blocks: compiled,
    raw_zwo_file: '',
  };
  built.name = reconcileWorkoutTitleWithBlocks(built);
  return built;
}

/**
 * Builds an exact-duration, phase-periodized structured native %FTP workout tailored to a rider's
 * explicit duration & training focus (e.g. "每周周三固定 3 小时有氧耐力/长坡输出").
 *
 * Critically: Across multi-week recurring rules, each week (W1 -> W2 -> W3 -> Deload -> Simulation -> Taper)
 * synthesizes a DISTINCT progressive workout structure (aerobic base -> sweetspot extension -> low-cadence
 * torque -> pre-fatigued durability -> race-pace negative split -> taper openers) rather than repeating
 * one static clone every week, while guaranteeing `duration_seconds === durationMin * 60` to the exact second.
 */
export function buildTailoredDurationWorkout(params: {
  durationMin: number;
  focus?: WeekdayTrainingRule['focus'];
  label?: string;
  phase?: PlanPhase;
  weekIndex?: number;
  isDeloadWeek?: boolean;
  customWorkout?: AiCustomWorkoutSpec;
  /** Only true for single-date/single-week bespoke edits; false for multi-week recurring weekday rules */
  allowStaticCustom?: boolean;
}): Workout {
  const targetMin = Math.max(25, Math.min(360, Math.round(params.durationMin)));
  const targetSec = targetMin * 60;
  const wk = Math.max(1, Math.round(params.weekIndex || 1));
  const phase: PlanPhase = params.phase || 'Capacity';
  const isDeload = Boolean(params.isDeloadWeek) && phase !== 'Taper';

  if (params.allowStaticCustom && params.customWorkout) {
    const compiled = sanitizeAiCustomWorkout(params.customWorkout, {
      idPrefix: `ai_rule_w${wk}`,
      fallbackName: params.label || `专属定制｜${targetMin}m`,
    });
    if (compiled && Math.abs(compiled.duration_seconds - targetSec) <= Math.max(600, targetSec * 0.15)) {
      return compiled;
    }
  }

  // Infer focus from customWorkout category if focus wasn't explicitly tagged
  const inferredFromCustom: WeekdayTrainingRule['focus'] | undefined =
    params.customWorkout?.category === 'vo2max'
      ? 'vo2max'
      : params.customWorkout?.category === 'threshold'
        ? 'threshold'
        : params.customWorkout?.category === 'sweetspot'
          ? targetMin >= 135
            ? 'climbing'
            : 'sweetspot'
          : params.customWorkout?.category === 'tempo'
            ? 'tempo'
            : params.customWorkout?.category === 'recovery'
              ? 'recovery'
              : undefined;

  const focus = params.focus || inferredFromCustom || (targetMin >= 135 ? 'endurance' : 'sweetspot');
  const warmSec = targetMin >= 120 ? 900 : targetMin >= 50 ? 600 : 360;
  const coolSec = targetMin >= 120 ? 600 : targetMin >= 50 ? 480 : 300;
  const mainSec = Math.max(600, targetSec - warmSec - coolSec);
  const blocks: WorkoutBlock[] = [{ type: 'Warmup', duration: warmSec, powerLow: 0.48, powerHigh: 0.68 }];

  const durLabel = targetMin >= 120 && targetMin % 60 === 0 ? `${targetMin / 60}h` : `${targetMin}m`;
  const baseLabel = (params.label?.trim() || '').replace(/[｜|].*$/, '').trim();
  let name = '';
  let desc = '';
  let category: Workout['category'] = 'endurance';
  let tags: string[] = ['endurance'];

  if (phase === 'Taper') {
    // Taper week: light Z2 cruise + 3×3m crisp neuromuscular openers without fatigue accumulation
    const openerCount = mainSec >= 2400 ? 3 : 2;
    const onEach = 180;
    const offEach = 180;
    const openerSpan = openerCount * onEach + (openerCount - 1) * offEach;
    const z2Rem = Math.max(300, mainSec - openerSpan);
    const z2Front = Math.round((z2Rem * 0.55) / 30) * 30;
    const z2Back = Math.max(120, z2Rem - z2Front);

    blocks.push({ type: 'SteadyState', duration: z2Front, power: 0.63, cadence: 90, text: '赛前轻齿比有氧松腿' });
    for (let i = 0; i < openerCount; i++) {
      blocks.push({
        type: 'SteadyState',
        duration: onEach,
        power: focus === 'recovery' ? 0.76 : 0.88,
        cadence: 94,
        text: `赛前神经唤醒 Openers #${i + 1}`,
      });
      if (i < openerCount - 1) {
        blocks.push({ type: 'SteadyState', duration: offEach, power: 0.55, cadence: 90 });
      }
    }
    blocks.push({ type: 'SteadyState', duration: z2Back, power: 0.6, cadence: 90, text: '轻松收尾不攒乳酸' });
    name = `${baseLabel || '赛前减量保锋'}｜${durLabel} 轻巡航 + ${openerCount}×3m 唤醒`;
    desc = `赛前减量周：保留固定骑行节奏的同时大幅降负荷，用 ${openerCount}×3m 轻快唤醒维持腿部张力。`;
    category = 'endurance';
    tags = ['endurance', 'recovery'];
  } else if (isDeload && focus !== 'recovery') {
    // Every 4th week deload: absorb cumulative block fatigue via low-IF aerobic flush + 2 brief tempo flushes
    if (mainSec >= 3600) {
      const flushEach = 480; // 8m light tempo flush
      const recBetween = 360;
      const z2Rem = Math.max(600, mainSec - (2 * flushEach + recBetween));
      const z2Front = Math.round((z2Rem * 0.5) / 30) * 30;
      const z2Back = Math.max(300, z2Rem - z2Front);
      blocks.push({ type: 'SteadyState', duration: z2Front, power: 0.64, cadence: 90, text: '减载周低心率有氧吸收' });
      blocks.push({ type: 'SteadyState', duration: flushEach, power: 0.76, cadence: 88, text: '轻节奏活腿 #1（不追高瓦）' });
      blocks.push({ type: 'SteadyState', duration: recBetween, power: 0.58, cadence: 92 });
      blocks.push({ type: 'SteadyState', duration: flushEach, power: 0.76, cadence: 88, text: '轻节奏活腿 #2' });
      blocks.push({ type: 'SteadyState', duration: z2Back, power: 0.63, cadence: 90, text: '轻松有氧排酸收官' });
    } else {
      blocks.push({ type: 'SteadyState', duration: mainSec, power: 0.63, cadence: 90, text: '减载周稳态低有氧排酸' });
    }
    name = `${baseLabel || '阶段减载吸收'} W${wk}｜${durLabel} 轻有氧超量恢复`;
    desc = `第 ${wk} 周减载吸收周：时长保持你的固定习惯，强度主动下调至 Z1–Z2 促进超量恢复。`;
    category = 'endurance';
    tags = ['endurance', 'recovery'];
  } else if (focus === 'recovery') {
    const p = wk % 2 === 1 ? 0.57 : 0.6;
    blocks.push({ type: 'SteadyState', duration: mainSec, power: p, cadence: 92, text: '轻松高踏频排酸' });
    name = `${baseLabel || '定制主动恢复'} W${wk}｜${durLabel}`;
    desc = `按你指定时长编排的 ${targetMin} 分钟 Z1–Z2 轻松恢复课，高踏频促循环、不叠加疲劳。`;
    category = 'recovery';
    tags = ['recovery', 'endurance'];
  } else if (focus === 'climbing' || (focus === 'endurance' && targetMin >= 135)) {
    const isClimbing = focus === 'climbing';
    const prefix = baseLabel || (isClimbing ? '定制长坡耐力' : '定制长距离耐力');

    if (mainSec >= 4800) {
      // Determine distinct weekly progression stage (0..4) across the training cycle
      const stage =
        phase === 'Simulation'
          ? 4
          : phase === 'Capacity'
            ? (wk - 1) % 2 // 0 = W1 aerobic foundation, 1 = W2 sweetspot/tempo extension
            : 2 + ((wk - 1) % 2); // 2 = Specificity low-cadence torque, 3 = Specificity pre-fatigued late durability

      if (stage === 0) {
        // Stage 0 (W1 Capacity Foundation): Z2 base + 3×12m gentle Tempo rhythm
        const reps = 3;
        const workEach = Math.min(720, Math.floor((mainSec * 0.34) / reps / 30) * 30);
        const recEach = 300;
        const workSpan = reps * workEach + (reps - 1) * recEach;
        const z2Rem = Math.max(600, mainSec - workSpan);
        const z2Front = Math.round((z2Rem * 0.52) / 30) * 30;
        const z2Back = Math.max(300, z2Rem - z2Front);
        const workPow = isClimbing ? 0.8 : 0.75;

        blocks.push({ type: 'SteadyState', duration: z2Front, power: 0.66, cadence: 89, text: '首周稳态 Z2 有氧建量' });
        for (let i = 0; i < reps; i++) {
          blocks.push({
            type: 'SteadyState',
            duration: workEach,
            power: workPow,
            cadence: isClimbing ? 80 : 88,
            text: `有氧节奏建量 #${i + 1} (${Math.round(workPow * 100)}%FTP)`,
          });
          if (i < reps - 1) blocks.push({ type: 'SteadyState', duration: recEach, power: 0.6, cadence: 90 });
        }
        blocks.push({ type: 'SteadyState', duration: z2Back, power: 0.67, cadence: 88, text: '稳态有氧续航收尾' });
        name = `${prefix} W${wk}｜${durLabel} 有氧建量 + ${reps}×${Math.round(workEach / 60)}m 节奏`;
        category = isClimbing ? 'tempo' : 'endurance';
      } else if (stage === 1) {
        // Stage 1 (W2 Capacity Extension): Z2 base + 3×15m SweetSpot / upper-Tempo extension
        const reps = 3;
        const workEach = Math.min(900, Math.floor((mainSec * 0.44) / reps / 30) * 30);
        const recEach = 360;
        const workSpan = reps * workEach + (reps - 1) * recEach;
        const z2Rem = Math.max(600, mainSec - workSpan);
        const z2Front = Math.round((z2Rem * 0.5) / 30) * 30;
        const z2Back = Math.max(300, z2Rem - z2Front);
        const workPow = isClimbing ? 0.86 : 0.79;

        blocks.push({ type: 'SteadyState', duration: z2Front, power: 0.68, cadence: 88, text: '前程稳态 Z2 预热底座' });
        for (let i = 0; i < reps; i++) {
          blocks.push({
            type: 'SteadyState',
            duration: workEach,
            power: workPow,
            cadence: isClimbing ? 76 : 86,
            text: isClimbing ? `甜区长坡延展 #${i + 1}` : `中程节奏巡航延展 #${i + 1}`,
          });
          if (i < reps - 1) blocks.push({ type: 'SteadyState', duration: recEach, power: 0.61, cadence: 90 });
        }
        blocks.push({ type: 'SteadyState', duration: z2Back, power: 0.68, cadence: 88, text: '后程稳态 Z2 抗心率漂移' });
        name = `${prefix} W${wk}｜${durLabel} Z2 + ${reps}×${Math.round(workEach / 60)}m ${isClimbing ? '甜区延展' : '节奏巡航'}`;
        category = isClimbing ? 'sweetspot' : 'endurance';
      } else if (stage === 2) {
        // Stage 2 (Specificity Torque): Z2 + 3×18m low-cadence climbing sweetspot / negative-split aero
        const reps = mainSec >= 7800 ? 3 : 2;
        const workEach = Math.min(1080, Math.floor((mainSec * 0.5) / reps / 30) * 30);
        const recEach = 360;
        const workSpan = reps * workEach + (reps - 1) * recEach;
        const z2Rem = Math.max(600, mainSec - workSpan);
        const z2Front = Math.round((z2Rem * 0.45) / 30) * 30;
        const z2Back = Math.max(300, z2Rem - z2Front);
        const workPow = isClimbing ? 0.89 : 0.82;

        blocks.push({ type: 'SteadyState', duration: z2Front, power: 0.68, cadence: 88, text: '前程有氧巡航 + 定时补碳' });
        for (let i = 0; i < reps; i++) {
          blocks.push({
            type: 'SteadyState',
            duration: workEach,
            power: workPow,
            cadence: isClimbing ? 71 : 86,
            text: isClimbing
              ? `低踏频长坡扭矩 #${i + 1} (${Math.round(workPow * 100)}%FTP · 70–72rpm)`
              : `专项节奏稳态推进 #${i + 1}`,
          });
          if (i < reps - 1) blocks.push({ type: 'SteadyState', duration: recEach, power: 0.6, cadence: 90 });
        }
        blocks.push({ type: 'SteadyState', duration: z2Back, power: 0.69, cadence: 88, text: '后程耐力巩固' });
        name = `${prefix} W${wk}｜${durLabel} ${reps}×${Math.round(workEach / 60)}m ${isClimbing ? '低踏频扭矩' : '专项节奏'}`;
        category = isClimbing ? 'sweetspot' : 'tempo';
      } else if (stage === 3) {
        // Stage 3 (Specificity Pre-Fatigued Durability): Long Z2 pre-fatigue FIRST, then 2×20m late threshold/sweetspot!
        const reps = 2;
        const workEach = Math.min(1200, Math.floor((mainSec * 0.42) / reps / 30) * 30);
        const recEach = 420;
        const workSpan = reps * workEach + recEach;
        const z2Rem = Math.max(900, mainSec - workSpan);
        const z2PreFatigue = Math.round((z2Rem * 0.78) / 30) * 30;
        const z2Tail = Math.max(180, z2Rem - z2PreFatigue);
        const workPow = isClimbing ? 0.92 : 0.85;

        blocks.push({
          type: 'SteadyState',
          duration: z2PreFatigue,
          power: 0.7,
          cadence: 88,
          text: '长程 Z2 疲劳前置（消耗糖原储备后再进主坡）',
        });
        blocks.push({
          type: 'SteadyState',
          duration: workEach,
          power: workPow,
          cadence: isClimbing ? 74 : 86,
          text: `后程抗衰减攻坚 #1 (${Math.round(workPow * 100)}%FTP)`,
        });
        blocks.push({ type: 'SteadyState', duration: recEach, power: 0.58, cadence: 90, text: '谷底补碳回血' });
        blocks.push({
          type: 'SteadyState',
          duration: workEach,
          power: workPow,
          cadence: isClimbing ? 74 : 86,
          text: `后程抗衰减攻坚 #2 (${Math.round(workPow * 100)}%FTP)`,
        });
        blocks.push({ type: 'SteadyState', duration: z2Tail, power: 0.65, cadence: 90, text: '冲顶后稳态排酸' });
        name = `${prefix} W${wk}｜${durLabel} 疲劳前置 + 后程 2×${Math.round(workEach / 60)}m 抗衰减`;
        category = isClimbing ? 'threshold' : 'sweetspot';
      } else {
        // Stage 4 (Simulation Negative-Split Finish): Z2 approach -> Mid climb tempo -> Summit threshold + kick!
        const midClimbSec = Math.min(1440, Math.round((mainSec * 0.24) / 30) * 30);
        const valleySec = 420;
        const summitSteadySec = Math.min(1080, Math.round((mainSec * 0.18) / 30) * 30);
        const summitKickSec = Math.min(480, Math.round((mainSec * 0.08) / 30) * 30);
        const usedWork = midClimbSec + valleySec + summitSteadySec + summitKickSec;
        const z2Rem = Math.max(600, mainSec - usedWork);
        const z2Approach = Math.round((z2Rem * 0.72) / 30) * 30;
        const z2Finish = Math.max(180, z2Rem - z2Approach);

        blocks.push({ type: 'SteadyState', duration: z2Approach, power: 0.69, cadence: 89, text: '赛前模拟前半程克制控瓦 + 60–90g/h 补碳' });
        blocks.push({
          type: 'SteadyState',
          duration: midClimbSec,
          power: isClimbing ? 0.85 : 0.8,
          cadence: isClimbing ? 78 : 88,
          text: '中段推进段（稳住呼吸不早冲）',
        });
        blocks.push({ type: 'SteadyState', duration: valleySec, power: 0.6, cadence: 90, text: '决胜段前补水回血' });
        blocks.push({
          type: 'SteadyState',
          duration: summitSteadySec,
          power: isClimbing ? 0.93 : 0.88,
          cadence: isClimbing ? 74 : 88,
          text: '后程决胜段阈值推进',
        });
        blocks.push({
          type: 'SteadyState',
          duration: summitKickSec,
          power: isClimbing ? 0.98 : 0.93,
          cadence: isClimbing ? 70 : 90,
          text: '终点冲顶负分段提速',
        });
        blocks.push({ type: 'SteadyState', duration: z2Finish, power: 0.64, cadence: 90, text: '冲线后稳态缓和' });
        name = `${prefix} W${wk}｜${durLabel} 赛前负分段与决胜坡模拟`;
        category = isClimbing ? 'threshold' : 'tempo';
      }
    } else {
      // Shorter 45-120m progressive climbing blocks across weeks
      const reps = wk % 2 === 1 ? 3 : 2;
      const recEach = 240;
      const workEach = Math.max(300, Math.floor((mainSec - (reps - 1) * recEach) / reps / 30) * 30);
      const leftover = mainSec - (reps * workEach + (reps - 1) * recEach);
      const workPow = Math.min(0.95, (isClimbing ? 0.86 : 0.72) + Math.min(3, wk - 1) * 0.02);
      for (let i = 0; i < reps; i++) {
        blocks.push({
          type: 'SteadyState',
          duration: workEach,
          power: Math.round(workPow * 100) / 100,
          cadence: isClimbing ? 70 + (wk % 2) * 4 : 88,
          text: isClimbing ? `爬坡专项输出 #${i + 1}` : `稳态有氧巡航 #${i + 1}`,
        });
        if (i < reps - 1) blocks.push({ type: 'SteadyState', duration: recEach, power: 0.58, cadence: 90 });
      }
      if (leftover >= 60) blocks.push({ type: 'SteadyState', duration: leftover, power: 0.64, cadence: 88 });
      name = `${prefix} W${wk}｜${durLabel} (${reps}×${Math.round(workEach / 60)}m)`;
      category = isClimbing ? 'sweetspot' : 'endurance';
    }
    tags = isClimbing ? ['sweetspot', 'endurance', 'climbing'] : ['endurance', 'tempo'];
    desc = `${name}：按周期第 ${wk} 周阶段目标递进编排。`;
  } else if (focus === 'endurance') {
    // Sub-135m endurance progression: alternate steady Z2 vs progressive Z2 ramp-steps across weeks
    if (wk % 2 === 1) {
      blocks.push({ type: 'SteadyState', duration: mainSec, power: 0.68, cadence: 89, text: '稳态 Z2 有氧巡航' });
      name = `${baseLabel || '定制有氧耐力'} W${wk}｜${durLabel} 稳态 Z2`;
    } else {
      const firstHalf = Math.round((mainSec * 0.55) / 30) * 30;
      const secondHalf = Math.max(180, mainSec - firstHalf);
      blocks.push({ type: 'SteadyState', duration: firstHalf, power: 0.66, cadence: 88, text: '前半程轻有氧热机' });
      blocks.push({ type: 'SteadyState', duration: secondHalf, power: 0.73, cadence: 90, text: '后半程高有氧负分段巡航' });
      name = `${baseLabel || '定制有氧耐力'} W${wk}｜${durLabel} 负分段 Z2`;
    }
    desc = `${name}：巩固基础有氧容量与踩踏经济性。`;
    category = 'endurance';
    tags = ['endurance'];
  } else if (focus === 'threshold' || focus === 'sweetspot' || focus === 'tempo') {
    const basePow = focus === 'threshold' ? 0.95 : focus === 'sweetspot' ? 0.88 : 0.8;
    const progOffset = phase === 'Capacity' ? (wk === 1 ? -0.02 : 0) : phase === 'Specificity' ? 0.02 : 0.03;
    const targetPow = Math.round(Math.min(1.02, Math.max(0.76, basePow + progOffset)) * 100) / 100;
    const zh = focus === 'threshold' ? '阈值' : focus === 'sweetspot' ? '甜区' : '节奏巡航';
    // Cap total high-intensity work time to realistic physiological limits (e.g. 42-54m threshold/sweetspot inside a 2h-3.5h ride)
    const maxTotalWorkSec =
      focus === 'threshold' ? 2880 : focus === 'sweetspot' ? 3600 : 4500;
    const maxSingleRepSec =
      focus === 'threshold' ? 960 : focus === 'sweetspot' ? 1200 : 1500;
    const desiredReps = mainSec >= 2400 ? ([3, 4, 3][(wk - 1) % 3] || 3) : mainSec >= 1500 ? 3 : 2;
    const recEach = focus === 'threshold' ? 300 : 240;
    const rawWorkPool = Math.min(maxTotalWorkSec, mainSec - (desiredReps - 1) * recEach);
    const workEach = Math.max(
      300,
      Math.min(maxSingleRepSec, Math.floor(rawWorkPool / desiredReps / 60) * 60)
    );
    const totalIntervalSpan = desiredReps * workEach + (desiredReps - 1) * recEach;
    const z2Rem = Math.max(0, mainSec - totalIntervalSpan);
    const z2Front = z2Rem >= 600 ? Math.round((z2Rem * 0.48) / 30) * 30 : 0;
    const z2Back = Math.max(0, z2Rem - z2Front);

    if (z2Front >= 180) {
      blocks.push({
        type: 'SteadyState',
        duration: z2Front,
        power: 0.67,
        cadence: 89,
        text: targetMin >= 150 ? '前程稳态 Z2 有氧铺垫（每小时补碳）' : '前段稳态 Z2 有氧热机',
      });
    }
    for (let i = 0; i < desiredReps; i++) {
      blocks.push({
        type: 'SteadyState',
        duration: workEach,
        power: targetPow,
        cadence: 87 + (wk % 2) * 2,
        text: `${zh}主段 #${i + 1} (${Math.round(targetPow * 100)}%FTP)`,
      });
      if (i < desiredReps - 1) blocks.push({ type: 'SteadyState', duration: recEach, power: 0.56, cadence: 90 });
    }
    if (z2Back >= 60) {
      blocks.push({
        type: 'SteadyState',
        duration: z2Back,
        power: 0.66,
        cadence: 88,
        text: '后段稳态 Z2 有氧续航（守住有氧上限）',
      });
    }
    const eachMin = Math.round(workEach / 60);
    name = baseLabel
      ? `${baseLabel}｜${durLabel} (${desiredReps}×${eachMin}m @${Math.round(targetPow * 100)}%)`
      : targetMin >= 135
        ? `耐力长骑 + ${zh}推进｜${durLabel} (${desiredReps}×${eachMin}m @${Math.round(targetPow * 100)}%)`
        : `持续${zh}推进｜${durLabel} (${desiredReps}×${eachMin}m @${Math.round(targetPow * 100)}%)`;
    desc =
      targetMin >= 105
        ? `${name}：贴合你的日常骑行时长，在稳态有氧底盘中嵌入 ${desiredReps}×${eachMin} 分钟高质量${zh}刺激。`
        : `${name}：精准积累 ${desiredReps * eachMin} 分钟有效${zh}时间。`;
    category = focus;
    tags = targetMin >= 135 ? [focus, 'endurance'] : [focus];
  } else {
    // vo2max progressive rotation: W1 3m@110% -> W2 4m@112% -> W3 4.5m@113% -> W4 2m@117%
    const durChoices = [180, 240, 270, 150];
    const powChoices = [1.1, 1.12, 1.14, 1.17];
    const pickIdx = (wk - 1) % durChoices.length;
    const onSec = durChoices[pickIdx];
    const onPow = powChoices[pickIdx];
    const offSec = onSec >= 240 ? 210 : 150;
    const reps = Math.max(3, Math.min(7, Math.floor(mainSec / (onSec + offSec))));
    const used = reps * (onSec + offSec);
    const leftover = mainSec - used;
    const gid = `vo2_grp_${Math.random().toString(36).slice(2, 6)}`;
    blocks.push({
      type: 'SteadyState',
      duration: onSec,
      power: onPow,
      cadence: 93,
      repeat: reps,
      groupId: gid,
      text: `VO2max 高摄氧间歇 (${Math.round(onPow * 100)}%FTP)`,
    });
    blocks.push({
      type: 'SteadyState',
      duration: offSec,
      power: 0.54,
      cadence: 88,
      repeat: reps,
      groupId: gid,
    });
    if (leftover >= 60) blocks.push({ type: 'SteadyState', duration: leftover, power: 0.65, cadence: 88 });
    const onLabel = onSec % 60 === 0 ? `${onSec / 60}m` : `${(onSec / 60).toFixed(1)}m`;
    name = `${baseLabel || '定制 VO2max'} W${wk}｜${durLabel} (${reps}×${onLabel})`;
    desc = `${name}：第 ${wk} 周摄氧上限递进刺激。`;
    category = 'vo2max';
    tags = ['vo2max'];
  }

  blocks.push({ type: 'Cooldown', duration: coolSec, powerLow: 0.6, powerHigh: 0.45 });

  // Guarantee mathematical exactness: sum of expanded canonical blocks === targetSec to the exact second
  const preSumSec = expandBlocks(blocks).reduce((acc, b) => acc + (b.duration || 0), 0);
  const preDiff = targetSec - preSumSec;
  if (preDiff !== 0) {
    let adjustIdx = -1;
    let longestSteady = -1;
    for (let i = 1; i < blocks.length - 1; i++) {
      if (
        blocks[i].type === 'SteadyState' &&
        !blocks[i].groupId &&
        (!blocks[i].repeat || blocks[i].repeat === 1) &&
        (blocks[i].duration || 0) > longestSteady
      ) {
        longestSteady = blocks[i].duration || 0;
        adjustIdx = i;
      }
    }
    if (adjustIdx >= 0 && (blocks[adjustIdx].duration || 0) + preDiff >= 60) {
      blocks[adjustIdx].duration = (blocks[adjustIdx].duration || 0) + preDiff;
    } else if (preDiff > 0) {
      blocks.splice(blocks.length - 1, 0, {
        type: 'SteadyState',
        duration: preDiff,
        power: 0.65,
        cadence: 88,
      });
    } else if ((blocks[0].duration || 0) + preDiff >= 180) {
      blocks[0].duration = (blocks[0].duration || 0) + preDiff;
    }
  }

  const expandedTailored = expandBlocks(blocks);
  let actualSec = 0;
  let weightedPow4 = 0;
  for (const b of expandedTailored) {
    const d = b.duration || 0;
    const p = getBlockPower(b);
    actualSec += d;
    weightedPow4 += d * Math.pow(p, 4);
  }
  const npPct = Math.round(Math.pow(weightedPow4 / Math.max(1, actualSec), 0.25) * 100) / 100;

  return {
    id: `ai_tailored_${focus}_${targetMin}m_w${wk}_${Math.random().toString(36).slice(2, 5)}`,
    name,
    description: desc,
    category,
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags,
    author: 'CyclingHub AI',
    duration_seconds: actualSec,
    normalized_power_pct: npPct,
    blocks,
    raw_zwo_file: '',
  };
}

/**
 * Auto-heals and backfills dirty/legacy Workout objects stored in users-db.json or returned by APIs:
 * 1) Converts legacy `IntervalsT` blocks ({ onDuration, offDuration, onPower, offPower }) into canonical
 *    CyclingHub `SteadyState` interval pairs (`groupId` + `repeat`).
 * 2) Repairs missing/NaN durations or >3 percentage powers.
 * 3) If blocks are completely empty or truncated (<55% of `duration_seconds`), backfills structured
 *    native %FTP blocks matching the workout's duration, category, and title so charts & exports NEVER break.
 */
export function healWorkoutObject(workout: Workout): { workout: Workout; healed: boolean } {
  if (!workout || typeof workout !== 'object') return { workout, healed: false };
  const rawBlocks = Array.isArray(workout.blocks) ? workout.blocks : [];

  let changed = false;
  const cleaned: WorkoutBlock[] = [];

  for (const b of rawBlocks) {
    if (!b || typeof b !== 'object') {
      changed = true;
      continue;
    }
    const anyB = b as any;
    if (anyB.type === 'IntervalsT' || (anyB.onDuration !== undefined && anyB.duration === undefined)) {
      changed = true;
      const rep = Math.max(1, Math.min(25, Math.round(Number(anyB.repeat) || 1)));
      const onDur = Math.round(Number(anyB.onDuration ?? (anyB.onMin ? Number(anyB.onMin) * 60 : 0)) || 0);
      const offDur = Math.round(Number(anyB.offDuration ?? (anyB.offMin ? Number(anyB.offMin) * 60 : 0)) || 0);
      const onPow = normalizePowerFraction(anyB.onPower ?? anyB.onPowerPct ?? anyB.power, 0.88, 0.45, 2.2);
      const offPow = normalizePowerFraction(anyB.offPower ?? anyB.offPowerPct, 0.58, 0.4, 0.9);
      const cad = Number.isFinite(Number(anyB.cadence)) ? Math.round(Number(anyB.cadence)) : undefined;
      const gid = `healed_grp_${cleaned.length}_${Math.random().toString(36).slice(2, 6)}`;
      if (onDur > 0) {
        cleaned.push({
          type: 'SteadyState',
          duration: onDur,
          power: onPow,
          ...(cad ? { cadence: cad } : {}),
          repeat: rep,
          groupId: gid,
        });
      }
      if (offDur > 0) {
        cleaned.push({
          type: 'SteadyState',
          duration: offDur,
          power: offPow,
          repeat: rep,
          groupId: gid,
        });
      }
      continue;
    }

    const dur = Number(b.duration);
    if (!Number.isFinite(dur) || dur <= 0) {
      changed = true;
      continue;
    }

    const fixed: WorkoutBlock = { ...b, duration: Math.round(dur) };
    if (fixed.power !== undefined && fixed.power > 3) {
      fixed.power = normalizePowerFraction(fixed.power, 0.72);
      changed = true;
    }
    if (fixed.powerLow !== undefined && fixed.powerLow > 3) {
      fixed.powerLow = normalizePowerFraction(fixed.powerLow, 0.5);
      changed = true;
    }
    if (fixed.powerHigh !== undefined && fixed.powerHigh > 3) {
      fixed.powerHigh = normalizePowerFraction(fixed.powerHigh, 0.68);
      changed = true;
    }
    if (
      fixed.type !== 'FreeRide' &&
      fixed.power === undefined &&
      fixed.powerLow === undefined &&
      fixed.powerHigh === undefined
    ) {
      fixed.power = 0.68;
      changed = true;
    }
    cleaned.push(fixed);
  }

  const expanded = expandBlocks(cleaned);
  const blockTotalSec = expanded.reduce((s, b) => s + (b.duration || 0), 0);
  const declaredSec = Number(workout.duration_seconds) || 0;

  // Backfill if blocks are empty OR badly truncated (<55% of declared duration on a non-lazy workout)
  const needsBackfill =
    !workout.chunk &&
    (cleaned.length === 0 || (declaredSec >= 1500 && blockTotalSec < declaredSec * 0.55));

  if (needsBackfill) {
    const targetMin = Math.max(30, Math.min(360, Math.round((declaredSec || 3600) / 60)));
    const nameStr = `${workout.name || ''} ${workout.description || ''}`;
    const inferredFocus: WeekdayTrainingRule['focus'] =
      workout.category === 'recovery'
        ? 'recovery'
        : /爬坡|长坡|高山|低踏频/.test(nameStr)
          ? 'climbing'
          : workout.category === 'vo2max'
            ? 'vo2max'
            : workout.category === 'threshold'
              ? 'threshold'
              : workout.category === 'sweetspot'
                ? 'sweetspot'
                : workout.category === 'tempo'
                  ? 'tempo'
                  : 'endurance';
    const rebuilt = buildTailoredDurationWorkout({
      durationMin: targetMin,
      focus: inferredFocus,
      label: workout.name,
    });
    return {
      workout: {
        ...workout,
        blocks: rebuilt.blocks,
        duration_seconds: rebuilt.duration_seconds,
        normalized_power_pct: rebuilt.normalized_power_pct,
        preview_bars: undefined,
      },
      healed: true,
    };
  }

  // Detect legacy PascalCase-dropped AI custom workouts (e.g. "降量恢复有氧｜120m @60–65% · 85rpm" dropped to 28m,
  // or "短VO2唤醒｜3×8m @110% · 90rpm" / "阈值抗衰减｜3×12m @96% · 90rpm" dropped to 3×4m @92%) and rebuild true blocks!
  const isAiCustomId =
    workout.source === 'CyclingHub AI' &&
    (String(workout.id || '').startsWith('ai_rev_') || String(workout.id || '').startsWith('ai_custom'));
  if (isAiCustomId && cleaned.length >= 3) {
    const titleStr = String(workout.name || '');
    const rpmM = titleStr.match(/(\d{2,3})\s*rpm/i);
    const cad = rpmM ? Math.max(55, Math.min(120, Number(rpmM[1]))) : undefined;
    const pctM = titleStr.match(/@\s*(\d{2,3})(?:\s*[–—-]\s*(\d{2,3}))?\s*%/);
    const claimedPow = pctM
      ? ((Number(pctM[1]) + Number(pctM[2] || pctM[1])) / 2) / 100
      : null;

    // Signature A: SteadyState fallback (600s warmup + 600s @0.72 + 480s cooldown = 1680s) when title claimed >= 45m
    const isDroppedSteady =
      cleaned.length === 3 &&
      blockTotalSec === 1680 &&
      cleaned[1].duration === 600 &&
      cleaned[1].power === 0.72;
    const durMinClaimM = titleStr
      .replace(/\d+\s*[×xX*]\s*\d+\s*m/gi, '')
      .match(/(?:^|[^\d])(\d{2,3})\s*(?:m|min|分钟)(?!\w)/i);
    if (isDroppedSteady && durMinClaimM && Number(durMinClaimM[1]) >= 45) {
      const targetTotalSec = Math.min(18000, Number(durMinClaimM[1]) * 60);
      const p = claimedPow && claimedPow >= 0.45 && claimedPow <= 0.95 ? Math.round(claimedPow * 100) / 100 : 0.63;
      const warmS = Math.min(900, Math.round(targetTotalSec * 0.12));
      const coolS = Math.min(600, Math.round(targetTotalSec * 0.08));
      const mainS = Math.max(1200, targetTotalSec - warmS - coolS);
      const rebuiltBlocks: WorkoutBlock[] = [
        { type: 'Warmup', duration: warmS, powerLow: 0.48, powerHigh: p, ...(cad ? { cadence: cad } : {}) },
        { type: 'SteadyState', duration: mainS, power: p, ...(cad ? { cadence: cad } : {}) },
        { type: 'Cooldown', duration: coolS, powerLow: p, powerHigh: 0.45 },
      ];
      const rebuiltW: Workout = {
        ...workout,
        category: p <= 0.62 ? 'recovery' : 'endurance',
        duration_seconds: targetTotalSec,
        normalized_power_pct: p,
        blocks: rebuiltBlocks,
        preview_bars: undefined,
      };
      rebuiltW.name = reconcileWorkoutTitleWithBlocks(rebuiltW);
      return { workout: rebuiltW, healed: true };
    }

    // Signature B: IntervalsT fallback (600s warmup + 3×(240s @0.92 + 120..240s @0.55..0.56) + 480s cooldown)
    const isDroppedIntervals =
      cleaned.length === 4 &&
      cleaned[1].duration === 240 &&
      cleaned[1].power === 0.92 &&
      cleaned[2].duration >= 120 &&
      cleaned[2].duration <= 240;
    const intClaimM = titleStr.match(/(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(?:m|min|分钟)/i);
    if (isDroppedIntervals && (intClaimM || (claimedPow && Math.abs(claimedPow - 0.92) >= 0.04))) {
      const reps = intClaimM ? Math.max(1, Math.min(15, Math.round(Number(intClaimM[1])))) : 3;
      const p = claimedPow && claimedPow >= 0.6 && claimedPow <= 1.8 ? Math.round(claimedPow * 100) / 100 : 0.96;
      let onSec = intClaimM ? Math.round(Number(intClaimM[2]) * 60) : 240;
      if (p >= 1.07) {
        onSec = Math.min(onSec, 300);
        if (reps * onSec > 1200) onSec = Math.max(120, Math.floor(960 / reps / 60) * 60);
      }
      const offSec = p >= 1.05 ? 180 : 240;
      const gid = `healed_grp_${Math.random().toString(36).slice(2, 6)}`;
      const rebuiltBlocks: WorkoutBlock[] = [
        { type: 'Warmup', duration: 720, powerLow: 0.48, powerHigh: 0.72, ...(cad ? { cadence: cad } : {}) },
        { type: 'SteadyState', duration: onSec, power: p, ...(cad ? { cadence: cad } : {}), repeat: reps, groupId: gid },
        { type: 'SteadyState', duration: offSec, power: 0.55, repeat: reps, groupId: gid },
        { type: 'Cooldown', duration: 480, powerLow: 0.60, powerHigh: 0.45 },
      ];
      const exp = expandBlocks(rebuiltBlocks);
      const totS = exp.reduce((s, b) => s + b.duration, 0);
      const wPow4 = exp.reduce((s, b) => s + b.duration * Math.pow(getBlockPower(b), 4), 0);
      const np = Math.round(Math.pow(wPow4 / Math.max(1, totS), 0.25) * 100) / 100;
      const rebuiltW: Workout = {
        ...workout,
        category: p >= 1.06 ? 'vo2max' : p >= 0.93 ? 'threshold' : 'sweetspot',
        duration_seconds: totS,
        normalized_power_pct: np,
        blocks: rebuiltBlocks,
        preview_bars: undefined,
      };
      rebuiltW.name = reconcileWorkoutTitleWithBlocks(rebuiltW);
      return { workout: rebuiltW, healed: true };
    }
  }

  if (!changed) {
    if (isAiCustomId) {
      const reconciled = reconcileWorkoutTitleWithBlocks(workout);
      if (reconciled !== workout.name) {
        return { workout: { ...workout, name: reconciled }, healed: true };
      }
    }
    return { workout, healed: false };
  }

  let totalSec = 0;
  let weightedPow4 = 0;
  for (const b of expanded) {
    const d = b.duration || 0;
    const p = getBlockPower(b);
    totalSec += d;
    weightedPow4 += d * Math.pow(p, 4);
  }
  const npPct = totalSec > 0 ? Math.round(Math.pow(weightedPow4 / totalSec, 0.25) * 100) / 100 : workout.normalized_power_pct;

  return {
    workout: {
      ...workout,
      blocks: cleaned,
      duration_seconds: totalSec || workout.duration_seconds,
      normalized_power_pct: npPct,
      preview_bars: undefined,
    },
    healed: true,
  };
}

/**
 * Synthesizes a true 1:1 Full-Course GPX Route Terrain Simulation Workout using native %FTP blocks.
 * Walks chronologically from km 0 to gpx.distanceKm across every detected climb, approach flat,
 * false-flat, and descent (via profilePoints + climbs), normalizing total duration 1:1 to
 * gpx.estimatedFinishMin so a 100km GPX generates a realistic multi-hour full-course simulation.
 */
export function buildGpxRouteSimulationWorkout(gpx: GpxRouteProfile): Workout {
  const round2 = (v: number) => Math.round(v * 100) / 100;
  const fmtKm = (km: number) => (Math.round(km * 10) / 10).toString();
  const totalKm = Math.max(1, Number(gpx.distanceKm) || 20);
  const minPlausibleMin = Math.max(15, Math.round((totalKm / 44) * 60));
  const estMin = Math.max(
    minPlausibleMin,
    Math.round(Number(gpx.estimatedFinishMin) || Math.round((totalKm / 28) * 60))
  );
  const targetTotalSec = Math.max(900, Math.round((estMin * 60) / 30) * 30);
  const shortRoute = (gpx.routeName || '目标赛道').trim().slice(0, 18);
  const isItt = /(?:^|[^a-z])i?tt(?:[^a-z]|$)|计时赛|个人计时|单飞计时/i.test(gpx.routeName || '');

  // Distance & duration-aware physiological pacing so multi-hour epics (e.g. 100km / 3–6h) stay sustainable
  const flatCruisePct = isItt
    ? estMin <= 55
      ? 0.93
      : estMin <= 110
        ? 0.86
        : 0.78
    : estMin <= 75
      ? 0.78
      : estMin <= 140
        ? 0.74
        : estMin <= 220
          ? 0.7
          : 0.67;

  const climbPacingScale =
    estMin <= 90
      ? 1.0
      : estMin <= 180
        ? 1.0 - ((estMin - 90) / 90) * 0.05
        : Math.max(0.88, 0.95 - ((estMin - 180) / 180) * 0.07);

  const pts =
    gpx.hasElevation && Array.isArray(gpx.profilePoints) && gpx.profilePoints.length >= 2
      ? gpx.profilePoints
      : null;

  const eleAtKm = (km: number): number => {
    if (!pts) return 0;
    if (km <= pts[0][0]) return pts[0][1];
    const last = pts[pts.length - 1];
    if (km >= last[0]) return last[1];
    let lo = 0;
    let hi = pts.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid][0] <= km) lo = mid;
      else hi = mid;
    }
    const [k0, e0] = pts[lo];
    const [k1, e1] = pts[hi];
    const span = k1 - k0;
    return span > 0.001 ? e0 + ((km - k0) / span) * (e1 - e0) : e0;
  };

  interface RawRouteSeg {
    kind: 'non_climb' | 'climb';
    rawSec: number;
    power: number;
    cadence: number;
    text: string;
  }

  const rawSegs: RawRouteSeg[] = [];
  const sortedClimbs = [...(gpx.climbs || [])]
    .filter((c) => Number.isFinite(c.startKm) && Number.isFinite(c.endKm) && c.endKm > c.startKm)
    .sort((a, b) => a.startKm - b.startKm);

  const targetChunkKm = Math.max(2.5, Math.min(15, totalKm / 14));
  let flatWaveIdx = 0;

  const pushGapSegments = (gapStartKm: number, gapEndKm: number) => {
    const gapLen = gapEndKm - gapStartKm;
    if (gapLen < 0.35) return;

    const subCount = Math.max(1, Math.round(gapLen / targetChunkKm));
    interface GapWindow {
      terrain: 'fast_descent' | 'mild_descent' | 'false_flat' | 'flat';
      startKm: number;
      endKm: number;
      gradePct: number;
      rawSec: number;
      basePower: number;
      cadence: number;
      label: string;
    }

    const windows: GapWindow[] = [];
    for (let s = 0; s < subCount; s++) {
      const k0 = gapStartKm + (gapLen * s) / subCount;
      const k1 = gapStartKm + (gapLen * (s + 1)) / subCount;
      const subLenKm = Math.max(0.1, k1 - k0);
      const gradePct = pts ? ((eleAtKm(k1) - eleAtKm(k0)) / (subLenKm * 1000)) * 100 : 0;

      let terrain: GapWindow['terrain'] = 'flat';
      let speedKmh = isItt ? 35 : 30.5;
      let basePower = flatCruisePct;
      let cadence = 90;
      let label = isItt ? 'TT 气动巡航' : '平路巡航';

      if (gradePct <= -3.2) {
        terrain = 'fast_descent';
        speedKmh = 47;
        basePower = 0.5;
        cadence = 92;
        label = '下坡恢复排酸';
      } else if (gradePct <= -1.4) {
        terrain = 'mild_descent';
        speedKmh = 39;
        basePower = 0.56;
        cadence = 92;
        label = '缓下坡休整';
      } else if (gradePct >= 1.3) {
        terrain = 'false_flat';
        speedKmh = 23.5;
        basePower = Math.min(0.9, round2(flatCruisePct + 0.06));
        cadence = 85;
        label = '缓上坡顶瓦推进';
      }

      const rawSec = Math.max(45, (subLenKm / speedKmh) * 3600);
      const prev = windows[windows.length - 1];
      if (prev && prev.terrain === terrain && prev.rawSec + rawSec <= 1380) {
        const mergedLen = Math.max(0.1, k1 - prev.startKm);
        prev.endKm = k1;
        prev.rawSec += rawSec;
        prev.gradePct = pts ? ((eleAtKm(k1) - eleAtKm(prev.startKm)) / (mergedLen * 1000)) * 100 : 0;
      } else {
        windows.push({
          terrain,
          startKm: k0,
          endKm: k1,
          gradePct,
          rawSec,
          basePower,
          cadence,
          label,
        });
      }
    }

    for (const w of windows) {
      let power = w.basePower;
      let cadence = w.cadence;
      if (w.terrain === 'flat') {
        const wave = flatWaveIdx % 2 === 1 ? 0.03 : 0;
        power = round2(Math.min(0.96, w.basePower + wave));
        cadence = flatWaveIdx % 2 === 1 ? 88 : 91;
        flatWaveIdx++;
      }
      const gradeSuffix =
        Math.abs(w.gradePct) >= 1.3 ? ` (${w.gradePct > 0 ? '+' : ''}${w.gradePct.toFixed(1)}%)` : '';
      rawSegs.push({
        kind: 'non_climb',
        rawSec: w.rawSec,
        power,
        cadence,
        text: `km${fmtKm(w.startKm)}–${fmtKm(w.endKm)} ${w.label}${gradeSuffix}`,
      });
    }
  };

  let cursorKm = 0;
  for (const c of sortedClimbs) {
    const cStart = Math.max(cursorKm, Math.min(totalKm, c.startKm));
    const cEnd = Math.max(cStart, Math.min(totalKm, c.endKm));
    if (cEnd - cStart < 0.15) continue;

    if (cStart > cursorKm) {
      pushGapSegments(cursorKm, cStart);
    }

    const climbRawSec = Math.max(
      120,
      Math.round((Number(c.estMinutes) || Math.max(3, (c.lengthKm / 14) * 60)) * 60)
    );
    const basePct = Math.max(
      0.74,
      Math.min(1.08, round2((c.targetPctFtp || 0.9) * climbPacingScale))
    );
    const isSteep = c.maxGradePct >= 9 || c.avgGradePct >= 7.2;
    const spanKm = cEnd - cStart;

    if (climbRawSec >= 1800) {
      const m1 = cStart + spanKm * 0.4;
      const m2 = cStart + spanKm * 0.78;
      rawSegs.push({
        kind: 'climb',
        rawSec: climbRawSec * 0.4,
        power: round2(Math.max(0.72, basePct - 0.03)),
        cadence: isSteep ? 76 : 82,
        text: `${c.category} km${fmtKm(cStart)}–${fmtKm(m1)} 入坡稳节奏 (${c.avgGradePct}%)`,
      });
      rawSegs.push({
        kind: 'climb',
        rawSec: climbRawSec * 0.38,
        power: basePct,
        cadence: isSteep ? 72 : 78,
        text: `${c.category} km${fmtKm(m1)}–${fmtKm(m2)} 持续爬升 (${c.avgGradePct}%)`,
      });
      rawSegs.push({
        kind: 'climb',
        rawSec: climbRawSec * 0.22,
        power: round2(Math.min(1.1, basePct + (isSteep ? 0.06 : 0.03))),
        cadence: isSteep ? 68 : 75,
        text: isSteep
          ? `${c.category} km${fmtKm(m2)}–${fmtKm(cEnd)} 陡段冲顶 (最大${c.maxGradePct}%)`
          : `${c.category} km${fmtKm(m2)}–${fmtKm(cEnd)} 坡顶推进`,
      });
    } else if (climbRawSec >= 540 && isSteep) {
      const m1 = cStart + spanKm * 0.7;
      rawSegs.push({
        kind: 'climb',
        rawSec: climbRawSec * 0.7,
        power: basePct,
        cadence: 74,
        text: `${c.category} km${fmtKm(cStart)}–${fmtKm(m1)} (${c.avgGradePct}%) 稳态爬坡`,
      });
      rawSegs.push({
        kind: 'climb',
        rawSec: climbRawSec * 0.3,
        power: round2(Math.min(1.12, basePct + 0.06)),
        cadence: 68,
        text: `${c.category} km${fmtKm(m1)}–${fmtKm(cEnd)} 最大${c.maxGradePct}% 低踏频扭矩`,
      });
    } else {
      rawSegs.push({
        kind: 'climb',
        rawSec: climbRawSec,
        power: basePct,
        cadence: isSteep ? 70 : 82,
        text: `${c.category} km${fmtKm(cStart)}–${fmtKm(cEnd)} (${c.lengthKm}km @ ${c.avgGradePct}%)`,
      });
    }

    cursorKm = Math.max(cursorKm, cEnd);
  }

  if (cursorKm < totalKm) {
    pushGapSegments(cursorKm, totalKm);
  }

  if (rawSegs.length === 0) {
    rawSegs.push({
      kind: 'non_climb',
      rawSec: targetTotalSec,
      power: flatCruisePct,
      cadence: 90,
      text: `km0–${fmtKm(totalKm)} 全程巡航`,
    });
  }

  // Carve smooth opening Warmup & closing Cooldown from total route time so total duration matches 1:1
  const warmupSec = Math.min(600, Math.max(240, Math.round((targetTotalSec * 0.055) / 30) * 30));
  const cooldownSec = Math.min(480, Math.max(180, Math.round((targetTotalSec * 0.04) / 30) * 30));
  const rawTotalInitial = rawSegs.reduce((s, r) => s + r.rawSec, 0);
  const approxScale = targetTotalSec / Math.max(60, rawTotalInitial);

  if (rawSegs[0]?.kind === 'non_climb') {
    const afterCarve = rawSegs[0].rawSec - warmupSec / approxScale;
    if (afterCarve * approxScale < 120 && rawSegs.length > 1) {
      rawSegs.shift();
    } else {
      rawSegs[0].rawSec = Math.max(90, afterCarve);
    }
  }
  const lastIdx = rawSegs.length - 1;
  if (lastIdx >= 0 && rawSegs[lastIdx]?.kind === 'non_climb') {
    const afterCarve = rawSegs[lastIdx].rawSec - cooldownSec / approxScale;
    if (afterCarve * approxScale < 120 && rawSegs.length > 1) {
      rawSegs.pop();
    } else {
      rawSegs[lastIdx].rawSec = Math.max(90, afterCarve);
    }
  }

  const bodyTargetSec = Math.max(300, targetTotalSec - warmupSec - cooldownSec);
  const rawBodySum = Math.max(60, rawSegs.reduce((s, r) => s + r.rawSec, 0));

  const bodyBlocks: WorkoutBlock[] = rawSegs.map((seg) => ({
    type: 'SteadyState',
    duration: Math.max(90, Math.round(((seg.rawSec / rawBodySum) * bodyTargetSec) / 30) * 30),
    power: seg.power,
    cadence: seg.cadence,
    text: seg.text,
  }));

  // Absorb any 30s rounding remainder into the longest steady block so duration matches targetTotalSec 1:1
  const currentBodySec = bodyBlocks.reduce((s, b) => s + b.duration, 0);
  const driftSec = bodyTargetSec - currentBodySec;
  if (driftSec !== 0 && bodyBlocks.length > 0) {
    let longestIdx = 0;
    for (let i = 1; i < bodyBlocks.length; i++) {
      if (bodyBlocks[i].duration > bodyBlocks[longestIdx].duration) longestIdx = i;
    }
    bodyBlocks[longestIdx].duration = Math.max(90, bodyBlocks[longestIdx].duration + driftSec);
  }

  const firstTargetPower = round2(Math.min(0.84, Math.max(0.66, bodyBlocks[0]?.power ?? flatCruisePct)));
  const lastBodyPower = round2(
    Math.min(0.72, Math.max(0.55, bodyBlocks[bodyBlocks.length - 1]?.power ?? 0.62))
  );

  const blocks: WorkoutBlock[] = [
    {
      type: 'Warmup',
      duration: warmupSec,
      powerLow: 0.5,
      powerHigh: firstTargetPower,
      text: 'km0 起点发车渐进热身',
    },
    ...bodyBlocks,
    {
      type: 'Cooldown',
      duration: cooldownSec,
      powerLow: lastBodyPower,
      powerHigh: 0.45,
      text: `km${fmtKm(totalKm)} 终点冲线缓和冷身`,
    },
  ];

  let totalSec = 0;
  let weightedPow4 = 0;
  for (const b of blocks) {
    const d = Math.max(0, Number(b.duration) || 0);
    const p =
      typeof b.power === 'number'
        ? b.power
        : ((Number(b.powerLow) || 0.55) + (Number(b.powerHigh) || 0.65)) / 2;
    totalSec += d;
    weightedPow4 += d * Math.pow(p, 4);
  }
  const npPct = totalSec > 0 ? round2(Math.pow(weightedPow4 / totalSec, 0.25)) : 0.78;
  const climbDesc =
    sortedClimbs.length > 0
      ? `按 ${gpx.distanceKm}km 完整路书（累计 +${gpx.elevationGainM}m，含 ${sortedClimbs.length} 段爬坡与平路/下坡衔接）1:1 全程还原的原生 %FTP 赛道模拟课`
      : `按 ${gpx.distanceKm}km 完整路书地形起伏 1:1 全程还原的巡航配速模拟课`;

  return {
    id: `ai_gpx_sim_${Math.round(gpx.distanceKm)}_${gpx.elevationGainM}`,
    name: `GPX 赛道模拟｜${shortRoute}`,
    description: `${climbDesc}，支持直接导出 .ZWO / .FIT 或推送至 Intervals.icu 室内骑行台实景预演。`,
    category: estMin >= 135 ? 'endurance' : sortedClimbs.length > 0 ? 'threshold' : 'tempo',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags:
      sortedClimbs.length > 0
        ? ['endurance', 'sweetspot', 'threshold', 'climbing']
        : ['endurance', 'tempo'],
    author: 'CyclingHub AI',
    duration_seconds: totalSec,
    normalized_power_pct: npPct,
    blocks,
    raw_zwo_file: '',
  };
}

/**
 * Recommends 3–4 concrete GPX specialty workouts tailored to the parsed GPX route's
 * climbs, steepness, total finish duration/kJ, and the athlete's 90-day 6D limiter.
 */
export function recommendGpxSpecialtyWorkouts(params: {
  gpx: GpxRouteProfile;
  catalog: Workout[];
  audit?: TrainingAudit30d;
  ftp?: number;
}): GpxSpecialtyRecommendation[] {
  const { gpx, catalog, audit, ftp = 200 } = params;
  const recs: GpxSpecialtyRecommendation[] = [];
  const usedIds = new Set<string>();
  const climbs = gpx.climbs || [];
  const keyClimb = climbs.length > 0 ? [...climbs].sort((a, b) => b.gainM - a.gainM)[0] : null;
  const punchyClimbs = climbs.filter((c) => c.estMinutes >= 2 && c.estMinutes <= 9);

  // 1. Always lead with the true 1:1 Full-Course GPX Terrain Simulation Workout
  const simWorkout = buildGpxRouteSimulationWorkout(gpx);
  const simTotalMin = Math.round(simWorkout.duration_seconds / 60);
  const simHmLabel =
    simTotalMin >= 60
      ? `${Math.floor(simTotalMin / 60)}h${simTotalMin % 60 > 0 ? ` ${simTotalMin % 60}m` : ''}`
      : `${simTotalMin}m`;
  usedIds.add(simWorkout.id);
  recs.push({
    id: `rec_gpx_sim`,
    badge: '1:1 路书模拟',
    isGpxSimulation: true,
    targetClimbLabel:
      climbs.length > 0
        ? `全程 ${gpx.distanceKm}km · ↗${gpx.elevationGainM}m（${climbs.length} 段坡）`
        : `全程 ${gpx.distanceKm}km · 预计 ${simHmLabel}`,
    reason:
      climbs.length > 0
        ? `按 ${gpx.distanceKm}km 完整路书（平路推进、${climbs.length} 段爬坡与下坡休整）1:1 还原全程约 ${simHmLabel} 真实耗时与配速${
            gpx.lowCadenceTorqueNeeded ? `，陡段含 ${gpx.maxGradePct}% 低踏频扭矩` : ''
          }。`
        : `按 ${gpx.distanceKm}km 完整路书地形起伏 1:1 还原全程约 ${simHmLabel} 巡航配速与补给节奏。`,
    workout: simWorkout,
  });

  // 2. Primary library course matching the main physiological limiter of the route
  let usedVo2 = false;
  if (keyClimb && keyClimb.estMinutes >= 15) {
    const durTarget = Math.min(4800, Math.max(3300, Math.round(keyClimb.estMinutes * 60 * 1.45)));
    const w = matchWorkoutFromCatalog(
      catalog,
      durTarget,
      {
        searchTags: keyClimb.estMinutes >= 28 ? ['sweetspot', 'threshold'] : ['threshold'],
        minNp: 0.79,
        maxNp: 0.92,
      },
      usedIds,
      { minDurationSec: 2700, maxDurationSec: 5400 }
    );
    recs.push({
      id: `rec_gpx_primary`,
      badge: gpx.lowCadenceTorqueNeeded ? '长坡阈值 + 低踏频' : '决胜长坡阈值',
      targetClimbLabel: `${keyClimb.category} · 约 ${keyClimb.estMinutes} 分钟持续爬升`,
      reason: `对标 km ${keyClimb.startKm}–${keyClimb.endKm}（+${keyClimb.gainM}m）持续爬坡需求，延长 ${Math.round(
        keyClimb.targetPctFtp * 100
      )}% FTP 连续抗压时长${gpx.lowCadenceTorqueNeeded ? '，间歇段可刻意用 68–74rpm 练扭矩' : ''}。`,
      workout: w,
    });
  } else if (punchyClimbs.length >= 2) {
    usedVo2 = true;
    const w = matchWorkoutFromCatalog(
      catalog,
      3600,
      { searchTags: ['vo2max', 'threshold'], minNp: 0.79, maxNp: 0.95 },
      usedIds,
      { minDurationSec: 2400, maxDurationSec: 4500 }
    );
    recs.push({
      id: `rec_gpx_primary`,
      badge: '多坡 VO2 拉扯',
      targetClimbLabel: `${punchyClimbs.length} 段中短陡坡`,
      reason: `路书包含 ${punchyClimbs.length} 段 2–9 分钟起伏陡坡，强化反复高强度攻坡与坡顶快速清酸能力。`,
      workout: w,
    });
  } else {
    const w = matchWorkoutFromCatalog(
      catalog,
      4200,
      { searchTags: ['tempo', 'sweetspot', 'threshold'], minNp: 0.75, maxNp: 0.89 },
      usedIds,
      { minDurationSec: 2700, maxDurationSec: 5400 }
    );
    recs.push({
      id: `rec_gpx_primary`,
      badge: '巡航稳态阈值',
      targetClimbLabel: `${gpx.distanceKm}km · 均坡可控`,
      reason: `提升平路与缓起伏巡航经济性，用更低心率稳住高均速巡航。`,
      workout: w,
    });
  }

  // 3. Secondary route demand: steep punch VO2 OR high-kJ long endurance durability
  if (!usedVo2 && (gpx.maxGradePct >= 8.5 || punchyClimbs.length >= 1)) {
    const w = matchWorkoutFromCatalog(
      catalog,
      3600,
      { searchTags: ['vo2max', 'anaerobic'], minNp: 0.78, maxNp: 0.95 },
      usedIds,
      { minDurationSec: 2400, maxDurationSec: 4500 }
    );
    recs.push({
      id: `rec_gpx_secondary`,
      badge: '陡坡上限 / 防拉爆',
      targetClimbLabel: `最大坡度 ${gpx.maxGradePct}%`,
      reason: `针对路书最高 ${gpx.maxGradePct}% 陡坡与集团拉扯，抬高 3–5 分钟有氧上限，确保关键坡段不掉队。`,
      workout: w,
    });
  } else if (gpx.estimatedFinishMin >= 135) {
    const durTarget = Math.min(9000, Math.max(4800, Math.round(gpx.estimatedFinishMin * 60 * 0.6)));
    const w = matchWorkoutFromCatalog(
      catalog,
      durTarget,
      { searchTags: ['endurance', 'tempo', 'sweetspot'], minNp: 0.68, maxNp: 0.82 },
      usedIds,
      {
        minDurationSec: 4500,
        maxDurationSec: 10800,
        fallback: () => buildLongEnduranceWorkout(durTarget, 'Simulation'),
      }
    );
    recs.push({
      id: `rec_gpx_secondary`,
      badge: '长距抗衰减 & 补碳',
      targetClimbLabel: `预计完赛 ~${gpx.estimatedWorkKj} kJ`,
      reason: `对标全场约 ${gpx.estimatedWorkKj} kJ 消耗，练稳后程功率不衰减并提前测试每小时 60–90g 碳水补给。`,
      workout: w,
    });
  } else {
    const w = matchWorkoutFromCatalog(
      catalog,
      3600,
      { searchTags: ['sweetspot', 'tempo'], minNp: 0.75, maxNp: 0.86 },
      usedIds,
      { minDurationSec: 2400, maxDurationSec: 4500 }
    );
    recs.push({
      id: `rec_gpx_secondary`,
      badge: '甜区有氧底盘',
      targetClimbLabel: `${gpx.terrainArchetype}`,
      reason: `高效积累有氧容量、压低中后段心率漂移，为高强度专项打底。`,
      workout: w,
    });
  }

  // 4. Athlete's 90-day personal limiter synergy (when available)
  const limiter = audit?.abilityProfile?.limiter;
  if (limiter && limiter.recommendedTags.length > 0) {
    const w = matchWorkoutFromCatalog(
      catalog,
      3600,
      { searchTags: limiter.recommendedTags, minNp: 0.72, maxNp: 0.94 },
      usedIds,
      { minDurationSec: 2400, maxDurationSec: 4800 }
    );
    recs.push({
      id: `rec_gpx_limiter`,
      badge: `补强 90 天短板 · ${limiter.shortLabel}`,
      targetClimbLabel: `当前短板 ${limiter.rawValue}${limiter.rawUnit}`,
      reason: `结合你近 90 天第一短板「${limiter.label}」，赛前穿插补齐短板，避免赛道中后程暴露短板掉速。`,
      workout: w,
    });
  }

  return enrichGpxRecsWithCoachNotes(recs, { gpx, ftp });
}

export function generateRacePlan(params: {
  input: RacePlanInput;
  catalog: Workout[];
  recentActivities?: ActivityRecord[];
  gender?: 'M' | 'F';
  audit?: TrainingAudit30d;
  coachMemory?: CoachMemoryProfile | null;
}): TrainingPlan {
  const { input, catalog, recentActivities = [], gender = 'F', audit, coachMemory = null } = params;
  const isWeeklyFree = input.goalMode === 'weekly_free';
  const isImprovement = input.goalMode === 'improvement';
  const weeklyFocus: WeeklyFreeFocus = input.weeklyFocus || 'balanced';
  const resolvedLimiter: HexagonDimensionKey =
    input.targetLimiter || audit?.abilityProfile?.limiter.key || 'threshold';
  const gpx = !isImprovement && !isWeeklyFree && input.gpxProfile ? input.gpxProfile : null;
  const keyGpxClimb: GpxClimbSegment | null =
    gpx && gpx.climbs.length > 0
      ? [...gpx.climbs].sort((a, b) => b.gainM - a.gainM)[0]
      : null;
  const punchyGpxClimbs = gpx ? gpx.climbs.filter((c) => c.estMinutes >= 2 && c.estMinutes <= 9) : [];

  const startDate = input.startDate || toYmd(new Date());
  const effectiveImpWeeks =
    input.durationWeeks && input.durationWeeks >= 2
      ? Math.max(2, Math.min(16, Math.round(input.durationWeeks)))
      : 6;
  const effectiveTargetDate = isWeeklyFree
    ? addDays(startDate, 6)
    : isImprovement
      ? addDays(startDate, effectiveImpWeeks * 7 - 1)
      : input.raceDate;
  const normalizedInput: RacePlanInput = {
    ...input,
    goalMode: isWeeklyFree ? 'weekly_free' : isImprovement ? 'improvement' : 'race',
    weeklyFocus: isWeeklyFree ? weeklyFocus : input.weeklyFocus,
    durationWeeks: isWeeklyFree ? 1 : isImprovement ? effectiveImpWeeks : input.durationWeeks,
    targetLimiter: isImprovement ? resolvedLimiter : input.targetLimiter,
    raceDate: effectiveTargetDate,
  };

  const rawDays = isWeeklyFree ? 6 : Math.max(7, Math.min(112, daysBetween(startDate, effectiveTargetDate)));
  const totalWeeks = isWeeklyFree ? 1 : Math.max(2, Math.min(16, Math.ceil(rawDays / 7)));

  // Split weeks across Capacity -> Specificity -> Simulation -> Taper (or single flexible week for weekly_free)
  const taperW = isWeeklyFree ? 0 : 1;
  const remaining = Math.max(1, totalWeeks - taperW);
  const simW = isWeeklyFree ? 0 : remaining >= 4 ? Math.max(1, Math.round(remaining * 0.22)) : remaining >= 2 ? 1 : 0;
  const specW = isWeeklyFree ? 1 : remaining >= 2 ? Math.max(1, Math.round((remaining - simW) * 0.52)) : 0;
  const capW = isWeeklyFree ? 0 : Math.max(0, remaining - simW - specW);

  const phases: TrainingPlan['phases'] = [];
  if (isWeeklyFree) {
    const freeFocusMap: Record<WeeklyFreeFocus, string> = {
      balanced: '结合近期负荷安排 1–2 次适度专项刺激 + 有氧长骑，灵活保持竞技状态',
      endurance: '聚焦稳态 Z2 有氧容量与脂肪供能效率，控制神经疲劳不透支',
      climbing: '针对长坡耐受与坐姿低踏频扭矩安排专项刺激，兼顾周内恢复',
      threshold: '围绕甜区与乳酸阈值持续做功，高效推进巡航功率上限',
      recovery: '全周低心率轻齿比主动排酸与轻松有氧，消化近期累积疲劳',
    };
    phases.push({
      phase: weeklyFocus === 'recovery' ? 'Taper' : weeklyFocus === 'endurance' ? 'Capacity' : 'Specificity',
      label: '本周自由排课',
      weeks: 1,
      focus: freeFocusMap[weeklyFocus],
    });
  } else if (isImprovement) {
    const limName = LIMITER_LABELS[resolvedLimiter];
    if (capW > 0) phases.push({ phase: 'Capacity', label: '有氧底座期', weeks: capW, focus: '结合近 90 天骑量稳步建量，夯实有氧代谢与恢复底盘' });
    if (specW > 0) phases.push({ phase: 'Specificity', label: '短板攻坚期', weeks: specW, focus: `定向突破「${limName}」，每周 2 次精准刺激不叠加疲劳` });
    if (simW > 0) phases.push({ phase: 'Simulation', label: '综合转化期', weeks: simW, focus: '将短板专项增益融入实战稳态输出与长距离耐力' });
    phases.push({ phase: 'Taper', label: '恢复与复测周', weeks: taperW, focus: '降量排酸超量恢复，周末完成阶段功率复测验收进步' });
  } else {
    const specFocus = keyGpxClimb
      ? `对标 GPX 路书 ${gpx!.climbs.length} 段爬坡（核心坡 ${keyGpxClimb.lengthKm}km@${keyGpxClimb.avgGradePct}%，约 ${keyGpxClimb.estMinutes}m）强化专项功率`
      : '围绕赛道需求轮换阈值/Over-Under/VO2 质量刺激';
    const simFocus = gpx
      ? `按路书预计完赛 ${(gpx.estimatedFinishMin / 60).toFixed(1)}h（~${gpx.estimatedWorkKj}kJ）演练真实配速、后程抗衰减与补碳`
      : '演练真实比赛配速、后程抗衰减与每小时补给策略';
    if (capW > 0) phases.push({ phase: 'Capacity', label: '基础容量期', weeks: capW, focus: '打牢有氧底盘、积累甜区与可持续做功容量' });
    if (specW > 0) phases.push({ phase: 'Specificity', label: '专项强化期', weeks: specW, focus: specFocus });
    if (simW > 0) phases.push({ phase: 'Simulation', label: '赛前模拟期', weeks: simW, focus: simFocus });
    phases.push({ phase: 'Taper', label: '减量保锋期', weeks: taperW, focus: '训练量降至 55% 充分超量恢复，保留短激活维持比赛状态' });
  }

  const weekPhaseMap: PlanPhase[] = [];
  for (const p of phases) {
    for (let w = 0; w < p.weeks; w++) weekPhaseMap.push(p.phase);
  }

  const baseline90WeeklyH = audit?.window90d?.avgWeeklyHours ?? 0;
  const needsWeek1RampGuard =
    baseline90WeeklyH > 0 && normalizedInput.weeklyHours > baseline90WeeklyH * 1.32;

  const overrideWeekdays = Object.keys(normalizedInput.weekdayOverrides || {})
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7);
  const baseAvail = normalizedInput.availableDays.length >= 2 ? normalizedInput.availableDays : [2, 4, 6, 7];
  const avail = Array.from(new Set([...baseAvail, ...overrideWeekdays])).sort((a, b) => a - b);
  const goalProfile = resolveGoalProfile({
    input: normalizedInput,
    avail,
    audit,
    coachMemory,
  });
  const archetypeSeed = Array.from(goalProfile.archetype).reduce((s, ch) => s + ch.charCodeAt(0), 0);
  const usedIds = new Set<string>();
  const days: PlanDayItem[] = [];
  const totalDays = Math.min(rawDays + 1, totalWeeks * 7);
  const notesAll = normalizedInput.coachNotes || '';
  const startWeekday = getIsoWeekday(startDate);
  const hasActOnStart = recentActivities.some((a) => a.date === startDate);
  const noteDirectives = parseCoachNoteDirectives({
    coachNotes: notesAll,
    coachMemory,
    startWeekday,
    hasActivityOnStartDate: hasActOnStart,
  });

  // Parse explicit user weekday / weekend duration caps from coachNotes (e.g. "工作日最多 45 分钟", "周中每次不超过 60 分钟", "周中工作日压缩到 60 分钟以内")
  const explicitWeekdayCapSec = (() => {
    const mMin = notesAll.match(
      /(?:工作日|周中)[^，。；\n]{0,20}?(?:最多|不超过|以内|上限|压缩到?|控制在|<=|≤)\s*(\d{2,3})\s*(?:m|min|分钟)/i
    );
    if (mMin) return Math.max(1800, Math.min(7200, Number(mMin[1]) * 60));
    const mHr = notesAll.match(
      /(?:工作日|周中)[^，。；\n]{0,20}?(?:最多|不超过|以内|上限|压缩到?|控制在|<=|≤)\s*(\d+(?:\.\d+)?)\s*(?:h|小时)/i
    );
    if (mHr) return Math.max(1800, Math.min(7200, Math.round(Number(mHr[1]) * 3600)));
    if (/(?:工作日|周中).*(?:1\s*小时|一小时|60\s*分)|最多.*(?:60\s*分|1\s*小时|一小时)/i.test(notesAll)) return 3600;
    return null;
  })();
  const explicitWeekendCapSec = (() => {
    const mHr = notesAll.match(/周末[^，。；\n]{0,10}?(?:最多|不超过|以内|上限|改短到)\s*(\d+(?:\.\d+)?)\s*(?:h|小时)/i);
    if (mHr) return Math.max(3600, Math.min(18000, Math.round(Number(mHr[1]) * 3600)));
    const mMin = notesAll.match(/周末[^，。；\n]{0,10}?(?:最多|不超过|以内|上限|改短到)\s*(\d{2,3})\s*(?:m|min|分钟)/i);
    if (mMin) return Math.max(3600, Math.min(18000, Number(mMin[1]) * 60));
    return null;
  })();

  // Pre-solve each 7-day microcycle chunk using TRUE calendar dates (not ISO weekday subtraction!)
  // so non-Monday start dates never confuse Sunday->Monday adjacency or drop rides across Taper boundaries.
  for (let weekIndex = 0; weekIndex < totalWeeks; weekIndex++) {
    const chunkStartIdx = weekIndex * 7;
    const chunkEndIdx = Math.min(totalDays, chunkStartIdx + 7);
    if (chunkStartIdx >= chunkEndIdx) break;

    const phase = weekPhaseMap[weekIndex] || 'Taper';
    const chunkDates: Array<{
      dIdx: number;
      offset: number;
      date: string;
      weekday: number;
      daysToRace: number;
      isRaceDay: boolean;
      isAvailable: boolean;
    }> = [];
    for (let dIdx = chunkStartIdx; dIdx < chunkEndIdx; dIdx++) {
      const date = addDays(startDate, dIdx);
      const weekday = getIsoWeekday(date);
      const isRaceDay = !isWeeklyFree && date === effectiveTargetDate;
      const daysToRace = isWeeklyFree ? 999 : daysBetween(date, effectiveTargetDate);
      chunkDates.push({
        dIdx,
        offset: dIdx - chunkStartIdx,
        date,
        weekday,
        daysToRace,
        isRaceDay,
        isAvailable: avail.includes(weekday),
      });
    }

    // A chunk is Taper-protected only if its phase is Taper OR the majority of its riding days lie within 5 days of Race Day
    const chunkMinDaysToRace = Math.min(...chunkDates.filter((c) => !c.isRaceDay).map((c) => c.daysToRace));
    const chunkIsTaper = phase === 'Taper' || (!isWeeklyFree && chunkMinDaysToRace <= 3);
    const isDeloadWeek = totalWeeks >= 6 && weekIndex > 0 && weekIndex % 4 === 3 && !chunkIsTaper;
    const weekScale = isWeeklyFree
      ? weeklyFocus === 'recovery'
        ? 0.72
        : needsWeek1RampGuard
          ? 0.9
          : 1.0
      : chunkIsTaper
        ? 0.55
        : weekIndex === 0 && noteDirectives.firstWeekDeload
          ? 0.58
          : isDeloadWeek
            ? 0.78
            : weekIndex === 0 && needsWeek1RampGuard
              ? 0.86
              : 1.0;
    const targetWeekSec = normalizedInput.weeklyHours * 3600 * weekScale;

    const resolveOverrideMinForChunk = (ov: WeekdayTrainingRule, dayTaper: boolean): number => {
      if (dayTaper) return Math.max(40, Math.min(75, Math.round((ov.durationMin * 0.55) / 5) * 5));
      if (!ov.progressiveDuration) return ov.durationMin;
      const mult = isDeloadWeek
        ? 0.78
        : phase === 'Capacity'
          ? weekIndex === 0
            ? 0.86
            : 0.94
          : phase === 'Simulation'
            ? 1.08
            : 1.0;
      return Math.max(45, Math.round((ov.durationMin * mult) / 15) * 15);
    };

    // Eligible active riding slots in this chunk (excluding Race Day, already-ridden startDate, Week-1 explicit rest directives, and final 72h D-1..D-3 countdown)
    const normalAvailSlots = chunkDates.filter((c) => {
      if (!c.isAvailable || c.isRaceDay) return false;
      if (!isWeeklyFree && c.daysToRace <= 3) return false;
      if (weekIndex === 0 && c.dIdx === 0 && noteDirectives.alreadyRiddenStartDay) return false;
      if (weekIndex === 0 && noteDirectives.week1ByWeekday.get(c.weekday)?.kind === 'rest') return false;
      return true;
    });
    const w1DirectiveSlots =
      weekIndex === 0
        ? normalAvailSlots.filter((c) => noteDirectives.week1ByWeekday.has(c.weekday))
        : [];
    const overrideSlots = normalAvailSlots.filter((c) => {
      if (w1DirectiveSlots.some((w1) => w1.offset === c.offset)) return false;
      const ov = normalizedInput.weekdayOverrides?.[c.weekday];
      return Boolean(ov && ov.durationMin >= 25);
    });

    // Track hard/long offsets in TRUE calendar-day coordinates (including previous chunk's last 2 days to prevent cross-week 3-day streaks!)
    const hardOrLongOffsets = new Set<number>();
    for (let lookback = 1; lookback <= 2; lookback++) {
      const prevDay = days[days.length - lookback];
      if (
        prevDay &&
        (prevDay.dayType === 'quality' ||
          prevDay.dayType === 'long' ||
          (prevDay.workout?.duration_seconds || 0) >= 8100)
      ) {
        hardOrLongOffsets.add(-lookback);
      }
    }

    // Effective per-offset override map so we can automatically break 3-day consecutive hard/long override streaks!
    const effectiveOverridesByOffset = new Map<number, WeekdayTrainingRule>();
    let anchorQualityCount = 0;
    const longAnchorOffsets = new Set<number>();

    for (const w1s of w1DirectiveSlots) {
      const dir = noteDirectives.week1ByWeekday.get(w1s.weekday)!;
      if (dir.kind !== 'easy' && dir.kind !== 'rest') {
        hardOrLongOffsets.add(w1s.offset);
        anchorQualityCount++;
      } else if (dir.durationMin >= 135) {
        longAnchorOffsets.add(w1s.offset);
      }
    }

    for (const s of overrideSlots) {
      const rawOv = normalizedInput.weekdayOverrides![s.weekday];
      const effMin = resolveOverrideMinForChunk(rawOv, !isWeeklyFree && s.daysToRace <= 6);
      const isHardFocus =
        rawOv.focus === 'climbing' ||
        rawOv.focus === 'threshold' ||
        rawOv.focus === 'vo2max' ||
        rawOv.focus === 'sweetspot' ||
        rawOv.focus === 'tempo';
      const wouldBeHardOrLong = effMin >= 135 || isHardFocus;
      const causes3DayStreak =
        wouldBeHardOrLong &&
        hardOrLongOffsets.has(s.offset - 1) &&
        hardOrLongOffsets.has(s.offset - 2);

      if (causes3DayStreak) {
        // Hard physiological guardrail: break 3rd consecutive hard/long override day into 50m active recovery spin
        effectiveOverridesByOffset.set(s.offset, {
          durationMin: 50,
          focus: 'recovery',
          label: '连续负荷后主动恢复排酸',
        });
        continue;
      }

      effectiveOverridesByOffset.set(s.offset, rawOv);
      if (wouldBeHardOrLong) hardOrLongOffsets.add(s.offset);
      if (!chunkIsTaper && effMin >= 135) longAnchorOffsets.add(s.offset);
      const isStructuredIntervalOverride =
        rawOv.focus === 'vo2max' ||
        rawOv.focus === 'threshold' ||
        (effMin < 135 && (rawOv.focus === 'sweetspot' || rawOv.focus === 'climbing'));
      if (isStructuredIntervalOverride) anchorQualityCount++;
    }

    const longOverrideSlots = chunkIsTaper
      ? []
      : overrideSlots.filter((c) => longAnchorOffsets.has(c.offset));
    const nonOverrideSlots = normalAvailSlots.filter(
      (c) =>
        !overrideSlots.some((o) => o.offset === c.offset) &&
        !w1DirectiveSlots.some((w1) => w1.offset === c.offset)
    );

    const habit = !isWeeklyFree || weeklyFocus !== 'recovery' ? audit?.habitProfile : undefined;

    // Prefer placing the primary endurance anchor according to the rider's 90-day habit:
    // - Weekday-heavy riders (e.g. sunsun: Mon–Wed 2.5–3.5h, Sat ~1h) get their long anchor on their habitual longest weekday!
    // - Weekend-anchored & dual-weekend riders get their primary anchor on their longest weekend day (Sat/Sun).
    const w1HasWeekendDirective =
      weekIndex === 0 && w1DirectiveSlots.some((s) => s.weekday >= 6 || s.offset >= 4);
    const anchorEligibleSlots =
      chunkIsTaper || (weekIndex === 0 && noteDirectives.firstWeekDeload && w1HasWeekendDirective)
        ? []
        : nonOverrideSlots.filter((c) => isWeeklyFree || c.daysToRace >= 6);
    const weekendEligible = anchorEligibleSlots.filter((c) => c.weekday >= 6);

    const maxWeekdayHabitMin = habit
      ? Math.max(...[1, 2, 3, 4, 5].map((wd) => habit.perWeekdayTypicalMin[wd] || 0))
      : 0;
    const maxWeekendHabitMin = habit
      ? Math.max(habit.perWeekdayTypicalMin[6] || 0, habit.perWeekdayTypicalMin[7] || 0)
      : 0;
    const preferWeekdayLongAnchor =
      Boolean(
        habit &&
          habit.archetype === 'weekday_heavy' &&
          !normalizedInput.weekendHardRide &&
          maxWeekdayHabitMin >= Math.max(120, maxWeekendHabitMin * 1.35)
      );

    let preferredAnchorSlot: (typeof anchorEligibleSlots)[number] | null = null;
    if (preferWeekdayLongAnchor && anchorEligibleSlots.length > 0) {
      preferredAnchorSlot = [...anchorEligibleSlots].sort(
        (a, b) =>
          (habit!.perWeekdayTypicalMin[a.weekday] || 0) - (habit!.perWeekdayTypicalMin[b.weekday] || 0) ||
          a.offset - b.offset
      )[anchorEligibleSlots.length - 1];
    } else if (weekendEligible.length > 0) {
      preferredAnchorSlot = [...weekendEligible].sort(
        (a, b) =>
          (habit?.perWeekdayTypicalMin[a.weekday] || 0) - (habit?.perWeekdayTypicalMin[b.weekday] || 0) ||
          a.offset - b.offset
      )[weekendEligible.length - 1];
    } else if (anchorEligibleSlots.length > 0) {
      preferredAnchorSlot = anchorEligibleSlots[anchorEligibleSlots.length - 1];
    }

    const simWeekendOffset: number | null =
      !chunkIsTaper &&
      gpx &&
      gpx.estimatedFinishMin > 95 &&
      phase === 'Simulation' &&
      preferredAnchorSlot &&
      preferredAnchorSlot.daysToRace >= 7
        ? preferredAnchorSlot.offset
        : null;

    // Do NOT cancel the weekend long ride when a rider's 90-day habit proves they still ride big weekend hours (>=4.5h) alongside mid-week overrides!
    const keepWeekendLongAlongsideOverride =
      longOverrideSlots.length > 0 &&
      preferredAnchorSlot !== null &&
      preferredAnchorSlot.weekday >= 6 &&
      Boolean(habit && (habit.dualLongWeekendHabit || habit.avgWeekendTotalHours >= 4.5));

    let longOffset: number | null = chunkIsTaper
      ? null
      : simWeekendOffset !== null
        ? simWeekendOffset
        : longOverrideSlots.length > 0 && !keepWeekendLongAlongsideOverride
          ? null
          : preferredAnchorSlot
            ? preferredAnchorSlot.offset
            : null;
    if (
      longOffset !== null &&
      ((hardOrLongOffsets.has(longOffset - 1) && hardOrLongOffsets.has(longOffset - 2)) ||
        (hardOrLongOffsets.has(longOffset - 1) && hardOrLongOffsets.has(longOffset + 1)) ||
        (hardOrLongOffsets.has(longOffset + 1) && hardOrLongOffsets.has(longOffset + 2)))
    ) {
      longOffset = null;
    }

    if (longOffset !== null) {
      longAnchorOffsets.add(longOffset);
      if (
        simWeekendOffset === longOffset ||
        (normalizedInput.weekendHardRide && !chunkIsTaper) ||
        Boolean(habit?.dualLongWeekendHabit && !chunkIsTaper)
      ) {
        hardOrLongOffsets.add(longOffset);
      }
      if (simWeekendOffset === longOffset || (normalizedInput.weekendHardRide && !chunkIsTaper)) {
        anchorQualityCount++;
      }
    }

    // Dual-Weekend Long Block ("周中 2h，周末 7–10h"): when 90-day history proves the rider routinely rides
    // >=2.5h on BOTH Saturday AND Sunday, schedule a cohesive 2-day Sat+Sun endurance block while keeping
    // weekday quality sessions >=48h spaced on Tue/Thu!
    let secondaryLongOffset: number | null = null;
    if (
      habit?.dualLongWeekendHabit &&
      !chunkIsTaper &&
      !isDeloadWeek &&
      !explicitWeekendCapSec &&
      longOffset !== null &&
      longOverrideSlots.length === 0 &&
      normalizedInput.weeklyHours >= 10.5 &&
      goalProfile.weekendStyle !== 'crit_surges' &&
      goalProfile.weekendStyle !== 'short_neuro_base' &&
      weekendEligible.length >= 2 &&
      nonOverrideSlots.length >= 4
    ) {
      const otherWknd = weekendEligible.find((c) => c.offset !== longOffset);
      if (otherWknd) {
        const cand = otherWknd.offset;
        const hasH = (off: number) => off === cand || hardOrLongOffsets.has(off);
        const streak3 =
          (hasH(cand - 2) && hasH(cand - 1) && hasH(cand)) ||
          (hasH(cand - 1) && hasH(cand) && hasH(cand + 1)) ||
          (hasH(cand) && hasH(cand + 1) && hasH(cand + 2));
        if (!streak3) {
          secondaryLongOffset = cand;
          longAnchorOffsets.add(cand);
          hardOrLongOffsets.add(cand);
        }
      }
    }

    const qualityCandidateSlots = nonOverrideSlots.filter(
      (c) => c.offset !== longOffset && c.offset !== secondaryLongOffset
    );
    const maxWeeklyQuality = isWeeklyFree
      ? weeklyFocus === 'recovery'
        ? 0
        : weeklyFocus === 'endurance'
          ? 1
          : 2
      : chunkIsTaper || isDeloadWeek
        ? 1
        : 2;
    const qualitySlotsNeeded = Math.max(
      0,
      Math.min(qualityCandidateSlots.length, maxWeeklyQuality - anchorQualityCount)
    );

    const wouldCause3DayHardStreak = (candOff: number): boolean => {
      const has = (off: number) => off === candOff || hardOrLongOffsets.has(off);
      return (
        (has(candOff - 2) && has(candOff - 1) && has(candOff)) ||
        (has(candOff - 1) && has(candOff) && has(candOff + 1)) ||
        (has(candOff) && has(candOff + 1) && has(candOff + 2))
      );
    };

    const qualityOffsets: number[] = [];
    const remainingCands = [...qualityCandidateSlots];
    while (qualityOffsets.length < qualitySlotsNeeded && remainingCands.length > 0) {
      let bestSlot = remainingCands[0];
      let bestScore = -Infinity;
      let bestMinGap = 7;
      let bestStreak3 = false;
      for (const cand of remainingCands) {
        let minHardGap = 7;
        for (const h of hardOrLongOffsets) {
          minHardGap = Math.min(minHardGap, Math.abs(cand.offset - h));
        }
        const streak3 = wouldCause3DayHardStreak(cand.offset);
        const longGap = longOffset !== null ? Math.abs(cand.offset - longOffset) : 7;
        const gapScore = streak3
          ? -500
          : minHardGap <= 1
            ? goalProfile.wantsBackToBack
              ? 18
              : -140
            : minHardGap >= 3
              ? 60
              : 35;
        const longScore = goalProfile.wantsBackToBack && longGap === 1 ? 24 : longGap <= 1 ? -10 : 8;
        const weekendBonus = (longOverrideSlots.length > 0 || goalProfile.wantsBackToBack) && cand.weekday >= 6 ? 12 : 0;
        // 2-slot packing lookahead: avoid greedily picking the center day (e.g. Wed between Sun & Sat) when picking Tue+Thu fits 2 spaced quality sessions!
        let secondSlotBonus = 0;
        if (qualityOffsets.length === 0 && qualitySlotsNeeded >= 2 && minHardGap >= 2 && !streak3) {
          const leavesSecondSpaced = remainingCands.some((other) => {
            if (other.offset === cand.offset || Math.abs(other.offset - cand.offset) < 2) return false;
            for (const h of hardOrLongOffsets) {
              if (Math.abs(other.offset - h) < 2) return false;
            }
            return true;
          });
          if (leavesSecondSpaced) secondSlotBonus = 32;
        }
        const score = gapScore + longScore + weekendBonus + secondSlotBonus;
        if (score > bestScore) {
          bestScore = score;
          bestSlot = cand;
          bestMinGap = minHardGap;
          bestStreak3 = streak3;
        }
      }
      if (bestStreak3) break;
      if (!goalProfile.wantsBackToBack && bestMinGap <= 1 && (hardOrLongOffsets.size > 0 || qualityOffsets.length > 0)) {
        break;
      }
      qualityOffsets.push(bestSlot.offset);
      hardOrLongOffsets.add(bestSlot.offset);
      remainingCands.splice(remainingCands.indexOf(bestSlot), 1);
    }
    qualityOffsets.sort((a, b) => a - b);

    const anchoredOverrideSec = overrideSlots.reduce(
      (sum, s) =>
        sum +
        resolveOverrideMinForChunk(
          effectiveOverridesByOffset.get(s.offset) || normalizedInput.weekdayOverrides![s.weekday],
          !isWeeklyFree && s.daysToRace <= 6
        ) *
          60,
      0
    );
    const unanchoredCount = Math.max(1, nonOverrideSlots.length);
    const remainingWeekSec = Math.max(unanchoredCount * 2700, targetWeekSec - anchoredOverrideSec);

    // Precompute weekend / long-anchor budget & habit-weighted per-slot duration targets
    const hasDualLongBlock = longOffset !== null && secondaryLongOffset !== null;
    const primaryLongWd =
      longOffset !== null ? chunkDates.find((x) => x.offset === longOffset)?.weekday || 7 : 7;
    const secondaryLongWd =
      secondaryLongOffset !== null
        ? chunkDates.find((x) => x.offset === secondaryLongOffset)?.weekday || 6
        : 6;

    let primaryLongTargetSec = 0;
    let secondaryLongTargetSec = 0;
    if (hasDualLongBlock) {
      const combinedShare = Math.min(
        0.64,
        Math.max(0.46, ((habit?.weekendVolumeSharePct || 52) / 100) * 1.04)
      );
      const combinedWeekendSec = Math.min(
        Math.round(targetWeekSec * 0.66),
        Math.max(5 * 3600, Math.round(remainingWeekSec * combinedShare))
      );
      const wPrimary = Math.max(140, habit?.perWeekdayTypicalMin[primaryLongWd] || 220);
      const wSecondary = Math.max(130, habit?.perWeekdayTypicalMin[secondaryLongWd] || 200);
      primaryLongTargetSec = Math.round(((combinedWeekendSec * wPrimary) / (wPrimary + wSecondary)) / 300) * 300;
      secondaryLongTargetSec = Math.max(7200, combinedWeekendSec - primaryLongTargetSec);
    } else if (longOffset !== null) {
      const baseShare =
        overrideSlots.length > 0
          ? Math.min(0.44, goalProfile.weekendShareRatio + 0.04)
          : goalProfile.weekendShareRatio;
      let rawSec = remainingWeekSec * baseShare;
      const habitAnchorMin = habit?.perWeekdayTypicalMin[primaryLongWd] || 0;
      if (habitAnchorMin >= 150 && !chunkIsTaper) {
        rawSec = Math.min(
          remainingWeekSec * 0.48,
          Math.max(rawSec, Math.round(habitAnchorMin * 60 * weekScale * 0.92))
        );
      }
      primaryLongTargetSec = Math.min(
        goalProfile.weekendDurationBoundsSec[1],
        Math.max(goalProfile.weekendDurationBoundsSec[0], Math.round(rawSec / 300) * 300)
      );
    }

    const totalLongBudgetUsed = primaryLongTargetSec + secondaryLongTargetSec;
    const nonLongSlotList = nonOverrideSlots.filter(
      (c) => c.offset !== longOffset && c.offset !== secondaryLongOffset
    );
    const nonLongPoolSec = Math.max(
      Math.max(1, nonLongSlotList.length) * 2400,
      remainingWeekSec - totalLongBudgetUsed
    );
    const avgNonLongMin = Math.max(
      45,
      Math.round(nonLongPoolSec / Math.max(1, nonLongSlotList.length) / 60)
    );
    const weightForWeekday = (wd: number): number => {
      const hm = habit?.perWeekdayTypicalMin?.[wd] || 0;
      if (hm <= 0) return avgNonLongMin;
      return Math.round(0.72 * Math.max(35, Math.min(220, hm)) + 0.28 * avgNonLongMin);
    };
    const totalNonLongWeight = Math.max(
      1,
      nonLongSlotList.reduce((s, sl) => s + weightForWeekday(sl.weekday), 0)
    );
    const getHabitSlotTargetSec = (wd: number): number =>
      Math.round(((nonLongPoolSec * weightForWeekday(wd)) / totalNonLongWeight) / 300) * 300;

    for (const c of chunkDates) {
      const { date, weekday, offset, isRaceDay, daysToRace, isAvailable } = c;
      const isTaperProtected = chunkIsTaper || (!isWeeklyFree && daysToRace >= 1 && daysToRace <= 5);
      const effectiveDayPhase: PlanPhase = isTaperProtected ? 'Taper' : phase;

      if (isRaceDay) {
        if (isImprovement) {
          const retestWorkout = buildMilestoneRetestWorkout();
          const retestWatts = Math.round(normalizedInput.ftp * 0.84);
          const nutrition = calculateDailyNutrition({
            date,
            weightKg: normalizedInput.weightKg,
            gender,
            movingSec: retestWorkout.duration_seconds,
            avgWatts: retestWatts,
            isQuality: true,
            workSourceLabel: `能力复测日约 ${retestWatts}W × 1.0h`,
          });
          days.push({
            date,
            weekday,
            weekIndex: weekIndex + 1,
            phase: 'Taper',
            dayType: 'quality',
            title: `📊 阶段能力复测｜${normalizedInput.raceName}`,
            purpose: `检验 ${totalWeeks} 周「${LIMITER_LABELS[resolvedLimiter]}」提升成果，完成后同步数据即可自动刷新 eFTP 与六维能力雷达。`,
            stimulusTag: 'milestone_retest',
            workoutId: retestWorkout.id,
            workout: retestWorkout,
            nutrition,
          });
          continue;
        }

        const estRaceHours = gpx
          ? Math.max(0.8, gpx.estimatedFinishMin / 60)
          : Math.max(1.2, normalizedInput.distanceKm / (normalizedInput.raceType === 'climb' ? 18 : 30));
        const raceSec = Math.round(estRaceHours * 3600);
        const raceAvgW = gpx
          ? Math.max(90, Math.round((gpx.estimatedWorkKj * 1000) / Math.max(900, raceSec)))
          : Math.round(normalizedInput.ftp * (estRaceHours >= 3 ? 0.76 : 0.86));
        const nutrition = calculateDailyNutrition({
          date,
          weightKg: normalizedInput.weightKg,
          gender,
          movingSec: raceSec,
          avgWatts: raceAvgW,
          isQuality: true,
          workSourceLabel: `比赛日预估 ${raceAvgW}W × ${estRaceHours.toFixed(1)}h`,
        });
        const gpxRaceHint = keyGpxClimb
          ? `重点控好 km ${keyGpxClimb.startKm} 决胜坡（${keyGpxClimb.lengthKm}km @ ${keyGpxClimb.avgGradePct}%，目标 ~${Math.round(keyGpxClimb.targetPctFtp * 100)}% FTP）`
          : '前段克制稳住有氧节奏';
        days.push({
          date,
          weekday,
          weekIndex: weekIndex + 1,
          phase: 'Taper',
          dayType: raceSec >= 10800 ? 'long' : 'quality',
          title: `🏁 比赛日｜${normalizedInput.raceName}`,
          purpose: `${normalizedInput.distanceKm} km / 爬升 ${normalizedInput.elevationM} m（预计约 ${estRaceHours.toFixed(1)}h）· ${gpxRaceHint}，按每小时 60–90g 碳水稳定补给！`,
          stimulusTag: 'race_day',
          nutrition,
        });
        continue;
      }

      // Final 72-Hour Race / Retest Countdown Physiology Guard (D-1 / D-2 / D-3)
      if (!isWeeklyFree && daysToRace >= 1 && daysToRace <= 3) {
        const d1Weekday = getIsoWeekday(addDays(effectiveTargetDate, -1));
        const d1IsAvailable = avail.includes(d1Weekday);

        if (daysToRace === 1) {
          if (isAvailable) {
            const openers = buildPreRaceOpenersWorkout(isImprovement);
            const avgW = Math.round(normalizedInput.ftp * 0.64);
            const nutrition = calculateDailyNutrition({
              date,
              weightKg: normalizedInput.weightKg,
              gender,
              movingSec: openers.duration_seconds,
              avgWatts: avgW,
              isQuality: false,
              workSourceLabel: `赛前开腿激活 ${avgW}W × 40m`,
            });
            days.push({
              date,
              weekday,
              weekIndex: weekIndex + 1,
              phase: 'Taper',
              dayType: 'easy',
              title: openers.name,
              purpose: isImprovement
                ? '复测前 1 天：40 分钟轻快开腿激活（含 3×1m 高踏频唤醒），严控低负荷不耗糖原'
                : '赛前倒数第 1 天：40 分钟轻快开腿激活（含 3×1m 高踏频唤醒），只唤醒神经状态、绝不透支肌糖原',
              stimulusTag: 'pre_race_openers',
              workoutId: openers.id,
              workout: openers,
              nutrition,
            });
          } else {
            const nutrition = calculateDailyNutrition({
              date,
              weightKg: normalizedInput.weightKg,
              gender,
              movingSec: 0,
              avgWatts: 0,
              workSourceLabel: isImprovement ? '复测前完全休息日' : '赛前完全休息 & 补碳日',
            });
            days.push({
              date,
              weekday,
              weekIndex: weekIndex + 1,
              phase: 'Taper',
              dayType: 'rest',
              title: isImprovement ? '复测前完全休息日' : '赛前完全休息 & 补碳日',
              purpose: isImprovement
                ? '复测前 1 天完全休息（不做下肢力量），保证充足睡眠与碳水补库，明日满电测试'
                : '赛前最后 1 天完全休息（禁止下肢力量训练），重点补水补碳、检查车辆装备与早睡蓄能',
              stimulusTag: 'pre_race_rest',
              nutrition,
            });
          }
          continue;
        }

        if (daysToRace === 2) {
          if (!d1IsAvailable && isAvailable) {
            const openers = buildPreRaceOpenersWorkout(isImprovement);
            const avgW = Math.round(normalizedInput.ftp * 0.64);
            const nutrition = calculateDailyNutrition({
              date,
              weightKg: normalizedInput.weightKg,
              gender,
              movingSec: openers.duration_seconds,
              avgWatts: avgW,
              isQuality: false,
              workSourceLabel: `赛前开腿激活 ${avgW}W × 40m`,
            });
            days.push({
              date,
              weekday,
              weekIndex: weekIndex + 1,
              phase: 'Taper',
              dayType: 'easy',
              title: openers.name,
              purpose: isImprovement
                ? '复测前 2 天（明日全休）：40 分钟轻快开腿激活，保持神经张力并预留明日完全超量恢复'
                : '赛前倒数第 2 天（明日全休）：40 分钟轻快开腿激活，保持神经张力同时预留明日完全补碳恢复',
              stimulusTag: 'pre_race_openers',
              workoutId: openers.id,
              workout: openers,
              nutrition,
            });
          } else {
            const nutrition = calculateDailyNutrition({
              date,
              weightKg: normalizedInput.weightKg,
              gender,
              movingSec: 0,
              avgWatts: 0,
              workSourceLabel: isImprovement ? '复测前恢复与补碳日' : '赛前完全休息 & 充碳补库日',
            });
            days.push({
              date,
              weekday,
              weekIndex: weekIndex + 1,
              phase: 'Taper',
              dayType: 'rest',
              title: isImprovement ? '复测前完全休息 & 补库日' : '赛前完全休息 & 充碳补库日',
              purpose: isImprovement
                ? '复测前倒数第 2 天安排完全休息（不做下肢力量），配合明日短开腿实现充分超量恢复'
                : '赛前倒数第 2 天安排完全休息（不做下肢力量），开启高碳低纤补库，配合明日 40m 轻开腿以满电状态站上起点',
              stimulusTag: 'pre_race_rest',
              nutrition,
            });
          }
          continue;
        }

        if (daysToRace === 3) {
          if (isAvailable) {
            const flushSec = 2700;
            const flushWorkout = matchWorkoutFromCatalog(
              catalog,
              flushSec,
              { searchTags: ['recovery', 'endurance'], minNp: 0.48, maxNp: 0.64 },
              usedIds,
              {
                minDurationSec: 2100,
                maxDurationSec: 3300,
                fallback: () => buildEasyRecoveryWorkout(flushSec),
              }
            );
            const avgW = Math.round(normalizedInput.ftp * Math.max(0.52, flushWorkout.normalized_power_pct * 0.94));
            const nutrition = calculateDailyNutrition({
              date,
              weightKg: normalizedInput.weightKg,
              gender,
              movingSec: flushWorkout.duration_seconds,
              avgWatts: avgW,
              isQuality: false,
              workSourceLabel: `赛前轻踩排酸 ${avgW}W × ${Math.round(flushWorkout.duration_seconds / 60)}m`,
            });
            days.push({
              date,
              weekday,
              weekIndex: weekIndex + 1,
              phase: 'Taper',
              dayType: 'easy',
              title: flushWorkout.name,
              purpose: '进入赛前最后 72 小时减量保护，仅安排 40–50m 轻松 Z1–Z2 有氧促循环排酸，严控时长不透支',
              stimulusTag: 'pre_race_flush',
              workoutId: flushWorkout.id,
              workout: flushWorkout,
              nutrition,
            });
          } else {
            const nutrition = calculateDailyNutrition({
              date,
              weightKg: normalizedInput.weightKg,
              gender,
              movingSec: 0,
              avgWatts: 0,
              workSourceLabel: '赛前减量休息日',
            });
            days.push({
              date,
              weekday,
              weekIndex: weekIndex + 1,
              phase: 'Taper',
              dayType: 'rest',
              title: '赛前减量休息日',
              purpose: '进入赛前最后 72 小时，暂停下肢力量与大负荷训练，专注睡眠与软组织放松',
              stimulusTag: 'pre_race_rest',
              nutrition,
            });
          }
          continue;
        }
      }

      if (
        (weekIndex === 0 && c.dIdx === 0 && noteDirectives.alreadyRiddenStartDay) ||
        (weekIndex === 0 && noteDirectives.week1ByWeekday.get(weekday)?.kind === 'rest')
      ) {
        const isDoneToday = c.dIdx === 0 && noteDirectives.alreadyRiddenStartDay;
        const nutrition = calculateDailyNutrition({
          date,
          weightKg: input.weightKg,
          gender,
          movingSec: 0,
          avgWatts: 0,
          workSourceLabel: isDoneToday ? '今日骑行已完成（不再叠加排课）' : '按首周安排休息',
        });
        days.push({
          date,
          weekday,
          weekIndex: weekIndex + 1,
          phase: effectiveDayPhase,
          dayType: 'rest',
          title: isDoneToday ? '今日骑行已完成 · 恢复休息' : '完全休息日',
          purpose: isDoneToday
            ? '已记录你今日完成骑行，不再重复叠加计划课表，专注补水补碳与睡眠恢复'
            : '按你首周降量/日程安排完全休息，消化前期累积疲劳',
          stimulusTag: 'rest',
          nutrition,
        });
        continue;
      }

      if (!isAvailable) {
        const isStrength = input.strengthDays.includes(weekday);
        const nutrition = calculateDailyNutrition({
          date,
          weightKg: input.weightKg,
          gender,
          movingSec: 0,
          avgWatts: 0,
          workSourceLabel: isStrength
            ? isTaperProtected
              ? '减量周核心激活 & 拉伸日（无骑行）'
              : '休息/力量日（无骑行）'
            : '完全休息日',
        });
        days.push({
          date,
          weekday,
          weekIndex: weekIndex + 1,
          phase: effectiveDayPhase,
          dayType: 'rest',
          title: isStrength ? (isTaperProtected ? '轻量核心 & 拉伸恢复日' : '核心力量 & 恢复日') : '完全休息日',
          purpose: isStrength
            ? isTaperProtected
              ? '减量周仅做轻量核心稳定与下肢拉伸，避免大重量下肢力量造成延迟性酸痛'
              : '下肢力量/核心稳定（不叠加高强度骑行，确保次日恢复）'
            : '睡眠与碳水补库，消化前序训练适应',
          stimulusTag: isStrength ? 'strength' : 'rest',
          nutrition,
        });
        continue;
      }

      const w1Dir = weekIndex === 0 ? noteDirectives.week1ByWeekday.get(weekday) : undefined;
      const dayOverride = effectiveOverridesByOffset.get(offset) || normalizedInput.weekdayOverrides?.[weekday];
      const dayCapSec = weekday <= 5 ? explicitWeekdayCapSec : explicitWeekendCapSec;
      let workout: Workout;
      let dayType: DayType;
      let purpose: string;
      let stimulusTag: string;

      if (w1Dir && w1Dir.kind !== 'rest') {
        const built = buildWeek1DirectiveWorkout(w1Dir, noteDirectives.preferWarmupMin);
        workout = built.workout;
        dayType = built.dayType;
        purpose = built.purpose;
        stimulusTag = built.stimulusTag;
      } else if (dayOverride && dayOverride.durationMin >= 25) {
        const scaledMin = resolveOverrideMinForChunk(dayOverride, isTaperProtected);
        workout = buildTailoredDurationWorkout({
          durationMin: scaledMin,
          focus: dayOverride.focus,
          label: dayOverride.label,
          phase,
          weekIndex: weekIndex + 1,
          isDeloadWeek,
          customWorkout: isTaperProtected ? undefined : dayOverride.customWorkout,
          allowStaticCustom: false,
        });
        dayType =
          workout.duration_seconds >= 10800
            ? 'long'
            : dayOverride.focus === 'recovery' || (dayOverride.focus === 'endurance' && scaledMin < 135)
              ? 'easy'
              : 'quality';
        purpose =
          isTaperProtected
            ? `减量保锋周：保留固定骑行习惯并减量至 ${Math.round(workout.duration_seconds / 60)}m`
            : isDeloadWeek
              ? `第 ${weekIndex + 1} 周减载吸收：按固定时长下调强度消化前期负荷`
              : dayOverride.label
                ? `周期递进定制「${dayOverride.label}」（第 ${weekIndex + 1} 周阶段进阶 · ${Math.round(workout.duration_seconds / 60)}m）`
                : `按固定时长进行第 ${weekIndex + 1} 周周期递进训练（${Math.round(workout.duration_seconds / 60)}m）`;
        stimulusTag = `weekday_override_${dayOverride.focus || 'custom'}`;
      } else if (
        (longOffset !== null && offset === longOffset) ||
        (secondaryLongOffset !== null && offset === secondaryLongOffset)
      ) {
        const isPrimaryLong = offset === longOffset;
        if (isPrimaryLong && gpx && gpx.estimatedFinishMin > 95 && phase === 'Simulation' && daysToRace >= 7) {
          workout = buildGpxRouteSimulationWorkout(gpx);
          purpose = `GPX 1:1 全程赛道模拟：按 ${gpx.distanceKm}km 完整路书地形与预计完赛耗时实景预演目标配速、踏频与每小时补碳节奏`;
          stimulusTag = 'gpx_route_sim';
          dayType = workout.duration_seconds >= 10800 ? 'long' : 'quality';
        } else {
          let rawLongSec = isPrimaryLong ? primaryLongTargetSec : secondaryLongTargetSec;
          if (
            isPrimaryLong &&
            gpx &&
            !isTaperProtected &&
            longOverrideSlots.length === 0 &&
            goalProfile.weekendStyle !== 'crit_surges'
          ) {
            const gpxTargetSec = gpx.estimatedFinishMin * 60 * (phase === 'Simulation' ? 0.88 : 0.74);
            rawLongSec = Math.min(targetWeekSec * 0.46, Math.max(rawLongSec, gpxTargetSec));
          }
          if (dayCapSec) rawLongSec = Math.min(rawLongSec, dayCapSec);
          const isSecondDayOfWeekendBlock = hasDualLongBlock
            ? offset > Math.min(longOffset!, secondaryLongOffset!)
            : goalProfile.wantsBackToBack &&
              (qualityOffsets.includes(offset - 1) || hardOrLongOffsets.has(offset - 1));
          const composedWeekend = composeGoalSpecificWeekendWorkout({
            profile: goalProfile,
            phase,
            weekIndex,
            totalWeeks,
            isDeloadWeek,
            targetDurationSec: rawLongSec,
            raceName: normalizedInput.raceName,
            isBackToBackDay2: isSecondDayOfWeekendBlock,
            weekendHardRide: Boolean(normalizedInput.weekendHardRide && !isTaperProtected),
          });
          workout = composedWeekend.workout;
          purpose = composedWeekend.purpose;
          stimulusTag = composedWeekend.stimulusTag;
          dayType =
            workout.duration_seconds >= 10800
              ? 'long'
              : normalizedInput.weekendHardRide || goalProfile.weekendStyle === 'crit_surges'
                ? 'quality'
                : 'easy';
        }
      } else if (qualityOffsets.includes(offset)) {
        const qIdx = qualityOffsets.indexOf(offset);
        const slotTargetSec = getHabitSlotTargetSec(weekday);
        const habitDaySec = (habit?.perWeekdayTypicalMin?.[weekday] || 0) * 60;
        const isBigHabitWeekendQuality =
          weekday >= 6 && Boolean(habit?.dualLongWeekendHabit) && !explicitWeekendCapSec && !isTaperProtected;
        const highVolQualityCap = isBigHabitWeekendQuality
          ? 10200 // up to ~2.8h on Saturday when Wed=3h + dual-weekend habit so Sat+Sun still hits ~7h!
          : habitDaySec >= 6600
            ? Math.min(8400, Math.max(6600, habitDaySec + 600))
            : normalizedInput.weeklyHours >= 12 && avail.length <= 5
              ? 7800
              : 6000;
        const maxQualityDurSec = isTaperProtected
          ? 3600
          : dayCapSec
            ? dayCapSec
            : Math.max(
                3600,
                Math.min(highVolQualityCap, Math.max(slotTargetSec + 600, Math.round(targetWeekSec * 0.28)))
              );
        const longDayHandlesGpxSim = simWeekendOffset !== null;
        if (
          gpx &&
          phase === 'Simulation' &&
          !isTaperProtected &&
          qIdx === 0 &&
          !longDayHandlesGpxSim &&
          daysToRace >= 7 &&
          !(weekIndex === 0 && goalProfile.isGentleBaseline)
        ) {
          workout = buildGpxRouteSimulationWorkout(gpx);
          purpose = `GPX 1:1 全程赛道模拟：按 ${gpx.distanceKm}km 完整路书地形与预计完赛耗时预演目标配速与踏频节奏，检验赛前状态`;
          stimulusTag = 'gpx_route_sim';
        } else {
          const composed = composeGoalSpecificQualityWorkout({
            profile: goalProfile,
            phase: isTaperProtected ? 'Taper' : phase,
            qIdx,
            weekIndex,
            totalWeeks,
            isDeloadWeek,
            targetDurationSec: isTaperProtected ? 2700 : Math.min(maxQualityDurSec, slotTargetSec),
            maxDurationSec: maxQualityDurSec,
            raceName: normalizedInput.raceName,
            weeklyFocus,
            keyGpxClimb,
            gpx,
          });
          workout = composed.workout;
          purpose = composed.purpose;
          stimulusTag = composed.stimulusTag;
        }
        dayType = workout.duration_seconds >= 10800 ? 'long' : 'quality';
      } else {
        const isDayAfterLongOrHard = hardOrLongOffsets.has(offset - 1) || longAnchorOffsets.has(offset - 1);
        const isDayBeforeLong = longAnchorOffsets.has(offset + 1);
        const isWeekendAerobicSlot =
          weekday >= 6 && longOverrideSlots.length > 0 && !isDayAfterLongOrHard && !isDayBeforeLong;
        const easySeed = archetypeSeed + weekIndex * 7 + weekday;
        const fairEasyShareSec = getHabitSlotTargetSec(weekday);
        const habitDayMin = habit?.perWeekdayTypicalMin?.[weekday] || 0;
        // Never let an easy recovery/primer day reach >= 8400s (140m), keeping it strictly below the hard/long streak threshold while honoring 2h (120m) weekday habits!
        const habitEasyCapSec =
          habitDayMin >= 95 && !isTaperProtected
            ? Math.min(7500, Math.round(habitDayMin * 60 * 0.96))
            : 0;

        if (isDayAfterLongOrHard) {
          const prevWasLongAnchor = longAnchorOffsets.has(offset - 1);
          const baseRecCap = prevWasLongAnchor
            ? 3900
            : normalizedInput.weeklyHours >= 12 && avail.length <= 5
              ? 6000
              : normalizedInput.weeklyHours < 11.5
                ? 3600
                : 4500;
          const recCap = Math.max(baseRecCap, prevWasLongAnchor ? Math.min(6600, habitEasyCapSec) : habitEasyCapSec);
          const recSec = Math.max(
            2400,
            Math.min(dayCapSec || recCap, Math.min(recCap, Math.round((fairEasyShareSec * 0.9) / 300) * 300))
          );
          workout = matchWorkoutFromCatalog(
            catalog,
            recSec,
            { searchTags: ['recovery', 'endurance'], minNp: 0.45, maxNp: 0.64 },
            usedIds,
            {
              minDurationSec: Math.max(2100, Math.round(recSec * 0.8)),
              maxDurationSec: Math.max(3300, recSec + 300),
              varietySeed: easySeed,
              fallback: () => buildEasyRecoveryWorkout(recSec),
            }
          );
          purpose = '承接前一日高负荷/长骑，安排高踏频低功率主动恢复排酸，不叠加疲劳';
          stimulusTag = 'post_hard_recovery';
          dayType = 'easy';
        } else if (isDayBeforeLong) {
          const basePrimerCap = normalizedInput.weeklyHours >= 13 ? 4200 : 3000;
          const primerCap = Math.max(basePrimerCap, Math.min(6900, habitEasyCapSec));
          const primerSec = Math.max(2400, Math.min(dayCapSec || primerCap, Math.min(primerCap, fairEasyShareSec)));
          workout = matchWorkoutFromCatalog(
            catalog,
            primerSec,
            { searchTags: ['recovery', 'endurance'], minNp: 0.48, maxNp: 0.65 },
            usedIds,
            {
              minDurationSec: Math.max(2100, Math.round(primerSec * 0.8)),
              maxDurationSec: Math.max(3600, primerSec + 300),
              varietySeed: easySeed,
              fallback: () => buildEasyRecoveryWorkout(primerSec),
            }
          );
          purpose = '次日有长距离主课，今日轻快踩踏激活身体状态、保留糖原储备不透支';
          stimulusTag = 'pre_long_primer';
          dayType = 'easy';
        } else if (isWeekendAerobicSlot) {
          const wkndAeroSec = Math.max(
            4200,
            Math.min(dayCapSec || 8100, Math.max(fairEasyShareSec, habitEasyCapSec))
          );
          workout = matchWorkoutFromCatalog(
            catalog,
            wkndAeroSec,
            { searchTags: ['endurance', 'tempo'], minNp: 0.6, maxNp: 0.73 },
            usedIds,
            {
              minDurationSec: Math.max(3600, Math.round(wkndAeroSec * 0.8)),
              maxDurationSec: Math.max(4800, dayCapSec || wkndAeroSec + 600),
              varietySeed: easySeed,
              fallback: () => buildEasyRecoveryWorkout(wkndAeroSec),
            }
          );
          purpose = '配合周中长骑平衡全周有氧容量，稳态 Z2 巡航巩固耐力底座而不重复透支';
          stimulusTag = 'easy_aerobic';
          dayType = workout.duration_seconds >= 10800 ? 'long' : 'easy';
        } else {
          // If weekday-heavy rider has a short habitual weekend slot (e.g. sunsun Sat ~65m), honor that ceiling on weekend easy spins!
          const shortHabitCapSec =
            !isTaperProtected && weekday >= 6 && habitDayMin > 0 && habitDayMin <= 80 && habit?.archetype === 'weekday_heavy'
              ? Math.max(3600, Math.round(habitDayMin * 60 * 1.25))
              : 0;
          const isShortEventStyle =
            goalProfile.weekendStyle === 'crit_surges' || goalProfile.weekendStyle === 'short_neuro_base';
          const maxEasySec = isTaperProtected
            ? 3600
            : isShortEventStyle
              ? Math.min(dayCapSec || 5400, 5400)
              : dayCapSec || shortHabitCapSec || Math.max(longOverrideSlots.length > 0 ? 7800 : 6900, habitEasyCapSec);
          const easySec = Math.max(2400, Math.min(maxEasySec, fairEasyShareSec));
          workout = matchWorkoutFromCatalog(
            catalog,
            easySec,
            { searchTags: ['recovery', 'endurance'], minNp: 0.45, maxNp: isTaperProtected ? 0.65 : 0.69 },
            usedIds,
            {
              minDurationSec: isTaperProtected ? 2100 : Math.max(2400, Math.round(easySec * 0.8)),
              maxDurationSec: isTaperProtected
                ? 3900
                : isShortEventStyle
                  ? Math.min(6300, easySec + 600)
                  : Math.max(3900, easySec + 600),
              varietySeed: easySeed,
              fallback: () => buildEasyRecoveryWorkout(easySec),
            }
          );
          purpose = isTaperProtected
            ? '减量保锋期轻松 Z1–Z2 巡航，严控时长与强度、保留肌糖原与体能新鲜度'
            : '轻松 Z1–Z2 填充有氧容量，服务两次质量课之间的恢复';
          stimulusTag = 'easy_aerobic';
          dayType = 'easy';
        }
      }

      const estAvgWatts = Math.round(input.ftp * Math.max(0.52, workout.normalized_power_pct * 0.94));
      const nutrition = calculateDailyNutrition({
        date,
        weightKg: input.weightKg,
        gender,
        movingSec: workout.duration_seconds,
        avgWatts: estAvgWatts,
        isQuality: dayType === 'quality',
        workSourceLabel: `计划约 ${estAvgWatts}W × ${(workout.duration_seconds / 3600).toFixed(1)}h`,
      });

      days.push({
        date,
        weekday,
        weekIndex: weekIndex + 1,
        phase: effectiveDayPhase,
        dayType,
        title: workout.name,
        purpose,
        stimulusTag,
        workoutId: workout.id,
        workout,
        nutrition,
      });
    }
  }

  // Dynamic Re-planning Check: sports-science acute recovery (<=48h) & same-week quality quota check
  const dynamicAdjustmentAlert = evaluateDynamicAdjustmentAlert({
    days,
    recentActivities,
    referenceDate: startDate,
    allowBackToBack: Boolean(normalizedInput.allowBackToBack),
  });

  return enrichPlanWithCoachNotes(
    {
      id: `plan_${Date.now()}`,
      createdAt: new Date().toISOString(),
      input: normalizedInput,
      totalWeeks,
      phases,
      days,
      dynamicAdjustmentAlert,
    },
    { ftp: normalizedInput.ftp, audit }
  );
}

const REVISION_CATEGORY_SPEC: Record<
  'recovery' | 'endurance' | 'tempo' | 'sweetspot' | 'threshold' | 'vo2max' | 'anaerobic' | 'sprint',
  { label: string; dayType: DayType; searchTags: string[]; minNp: number; maxNp: number; defaultMin: number }
> = {
  recovery: {
    label: '轻松恢复排酸',
    dayType: 'easy',
    searchTags: ['recovery', 'endurance'],
    minNp: 0.45,
    maxNp: 0.65,
    defaultMin: 50,
  },
  endurance: {
    label: '稳态有氧耐力',
    dayType: 'easy',
    searchTags: ['endurance', 'tempo'],
    minNp: 0.6,
    maxNp: 0.74,
    defaultMin: 75,
  },
  tempo: {
    label: '节奏巡航 Tempo',
    dayType: 'quality',
    searchTags: ['tempo', 'sweetspot'],
    minNp: 0.72,
    maxNp: 0.83,
    defaultMin: 60,
  },
  sweetspot: {
    label: '甜区有氧强化',
    dayType: 'quality',
    searchTags: ['sweetspot', 'tempo'],
    minNp: 0.76,
    maxNp: 0.87,
    defaultMin: 60,
  },
  threshold: {
    label: '阈值攻坚',
    dayType: 'quality',
    searchTags: ['threshold', 'sweetspot'],
    minNp: 0.79,
    maxNp: 0.92,
    defaultMin: 60,
  },
  vo2max: {
    label: 'VO2max 最大摄氧',
    dayType: 'quality',
    searchTags: ['vo2max', 'interval'],
    minNp: 0.79,
    maxNp: 0.95,
    defaultMin: 60,
  },
  anaerobic: {
    label: '无氧拉扯专项',
    dayType: 'quality',
    searchTags: ['anaerobic', 'vo2max'],
    minNp: 0.76,
    maxNp: 0.95,
    defaultMin: 55,
  },
  sprint: {
    label: '神经冲刺爆发',
    dayType: 'quality',
    searchTags: ['sprint', 'anaerobic'],
    minNp: 0.66,
    maxNp: 0.86,
    defaultMin: 50,
  },
};

function recalcDayNutrition(
  day: PlanDayItem,
  input: RacePlanInput,
  gender: 'M' | 'F'
) {
  if (!day.workout || day.dayType === 'rest') {
    return calculateDailyNutrition({
      date: day.date,
      weightKg: input.weightKg,
      gender,
      movingSec: 0,
      avgWatts: 0,
      workSourceLabel: day.stimulusTag === 'strength' ? '休息/力量日（无骑行）' : '完全休息日',
    });
  }
  const estAvgWatts = Math.round(input.ftp * Math.max(0.52, day.workout.normalized_power_pct * 0.94));
  return calculateDailyNutrition({
    date: day.date,
    weightKg: input.weightKg,
    gender,
    movingSec: day.workout.duration_seconds,
    avgWatts: estAvgWatts,
    isQuality: day.dayType === 'quality',
    workSourceLabel: `计划约 ${estAvgWatts}W × ${(day.workout.duration_seconds / 3600).toFixed(1)}h`,
  });
}

/**
 * Applies surgical, date-accurate user modification operations onto an existing TrainingPlan
 * without wiping unaffected days or losing appliedToCalendar status.
 */
export function applyPlanRevisionOps(params: {
  plan: TrainingPlan;
  ops: PlanRevisionOp[];
  catalog: Workout[];
  gender?: 'M' | 'F';
  audit?: TrainingAudit30d;
  coachMemory?: CoachMemoryProfile | null;
  recentActivities?: ActivityRecord[];
}): { plan: TrainingPlan; appliedChanges: string[] } {
  const { catalog, gender = 'F', audit, coachMemory, recentActivities } = params;
  const nextPlan: TrainingPlan = {
    ...params.plan,
    days: params.plan.days.map((d) => ({ ...d })),
  };
  const appliedChanges: string[] = [];
  const pinnedDates = new Set<string>();
  const affectedSingleWeeks = new Set<number>();

  const getWeekUsedIds = (weekIndex: number, excludeDate?: string) => {
    const s = new Set<string>();
    for (const d of nextPlan.days) {
      if (d.weekIndex === weekIndex && d.date !== excludeDate && d.workoutId) {
        s.add(d.workoutId);
      }
    }
    return s;
  };

  for (const op of params.ops) {
    if (op.op === 'set_rest') {
      const target = nextPlan.days.find((d) => d.date === op.date);
      if (!target || target.stimulusTag === 'race_day') continue;
      target.dayType = 'rest';
      target.stimulusTag = op.isStrength ? 'strength' : 'rest';
      target.title = op.isStrength ? '核心力量 & 恢复日' : '完全休息日';
      target.purpose = op.reason?.trim() || (op.isStrength ? '按你要求改为核心/力量恢复日，不安排骑行' : '按你的日程意见改为完全休息日，专注恢复');
      target.workout = undefined;
      target.workoutId = undefined;
      target.nutrition = recalcDayNutrition(target, nextPlan.input, gender);
      pinnedDates.add(target.date);
      affectedSingleWeeks.add(target.weekIndex);
      appliedChanges.push(`${target.date} 改为${op.isStrength ? '力量恢复日' : '休息日'}（同周课表已联动平衡）`);
    } else if (op.op === 'swap_day') {
      const a = nextPlan.days.find((d) => d.date === op.dateA);
      const b = nextPlan.days.find((d) => d.date === op.dateB);
      if (!a || !b || a.date === b.date) continue;
      const fields = ['dayType', 'title', 'purpose', 'stimulusTag', 'workoutId', 'workout', 'replacedByActivityId', 'replacementReason'] as const;
      const snapA = Object.fromEntries(fields.map((k) => [k, a[k]]));
      for (const k of fields) {
        (a as any)[k] = b[k];
        (b as any)[k] = snapA[k];
      }
      a.nutrition = recalcDayNutrition(a, nextPlan.input, gender);
      b.nutrition = recalcDayNutrition(b, nextPlan.input, gender);
      pinnedDates.add(a.date);
      pinnedDates.add(b.date);
      affectedSingleWeeks.add(a.weekIndex);
      affectedSingleWeeks.add(b.weekIndex);
      appliedChanges.push(`互换 ${a.date} 与 ${b.date} 的训练安排`);
    } else if (op.op === 'replace_workout') {
      const target = nextPlan.days.find((d) => d.date === op.date);
      if (!target || target.stimulusTag === 'race_day') continue;
      const used = getWeekUsedIds(target.weekIndex, target.date);
      if (target.workoutId) used.add(target.workoutId);

      let picked: Workout;
      let nextDayType: DayType;
      let label: string;

      if (op.targetCategory === 'gpx_sim' && nextPlan.input.gpxProfile) {
        picked = buildGpxRouteSimulationWorkout(nextPlan.input.gpxProfile);
        nextDayType = picked.duration_seconds >= 10800 ? 'long' : 'quality';
        label = 'GPX 1:1 全程赛道模拟';
      } else if (
        op.targetCategory === 'vo2max' ||
        op.targetCategory === 'threshold' ||
        op.targetCategory === 'sweetspot' ||
        op.targetCategory === 'anaerobic' ||
        op.targetCategory === 'sprint'
      ) {
        const cat = op.targetCategory;
        const spec = REVISION_CATEGORY_SPEC[cat];
        const durMin = Math.max(40, Math.min(135, Math.round(op.durationMin || spec.defaultMin)));
        const durSec = durMin * 60;
        const baseProfile = resolveGoalProfile({
          input: { ...nextPlan.input, stimulusEmphasis: cat },
          avail: nextPlan.input.availableDays || [2, 4, 6, 7],
        });
        const composed = composeGoalSpecificQualityWorkout({
          profile: baseProfile,
          phase: target.phase === 'Taper' ? 'Specificity' : target.phase,
          qIdx: 0,
          weekIndex: Math.max(0, target.weekIndex - 1),
          totalWeeks: nextPlan.totalWeeks,
          isDeloadWeek: false,
          targetDurationSec: durSec,
          maxDurationSec: op.durationMin ? durSec + 120 : durSec + 600,
          raceName: nextPlan.input.raceName,
          weeklyFocus: nextPlan.input.weeklyFocus,
        });
        picked = composed.workout;
        nextDayType = 'quality';
        label = spec.label;
      } else {
        const cat = op.targetCategory === 'gpx_sim' ? 'threshold' : op.targetCategory;
        const spec = REVISION_CATEGORY_SPEC[cat] || REVISION_CATEGORY_SPEC.sweetspot;
        const durMin = Math.max(30, Math.min(240, Math.round(op.durationMin || spec.defaultMin)));
        const durSec = durMin * 60;
        const maxNp = op.maxNpPct ? Math.min(spec.maxNp, op.maxNpPct) : spec.maxNp;
        picked = matchWorkoutFromCatalog(
          catalog,
          durSec,
          { searchTags: spec.searchTags, minNp: Math.min(spec.minNp, maxNp), maxNp },
          used,
          {
            minDurationSec: Math.max(1800, Math.round(durSec * 0.68)),
            maxDurationSec: op.durationMin ? durSec + 180 : Math.max(durSec + 900, Math.round(durSec * 1.25)),
            fallback: () =>
              cat === 'recovery'
                ? buildEasyRecoveryWorkout(durSec)
                : durSec >= 5400 && cat === 'endurance'
                  ? buildLongEnduranceWorkout(durSec, target.phase)
                  : buildEasyRecoveryWorkout(durSec),
          }
        );
        nextDayType = picked.duration_seconds >= 10800 ? 'long' : spec.dayType;
        label = spec.label;
      }

      target.dayType = nextDayType;
      target.title = picked.name;
      target.workoutId = picked.id;
      target.workout = picked;
      target.stimulusTag = `revised_${op.targetCategory}`;
      target.purpose = op.focusNote?.trim()
        ? `${label}：${op.focusNote.trim()}`
        : `已按你的意见调整为${label}（${Math.round(picked.duration_seconds / 60)}m · NP ${Math.round(
            picked.normalized_power_pct * 100
          )}% FTP）`;
      target.nutrition = recalcDayNutrition(target, nextPlan.input, gender);
      pinnedDates.add(target.date);
      affectedSingleWeeks.add(target.weekIndex);
      appliedChanges.push(`${target.date} 换为「${picked.name}」(${Math.round(picked.duration_seconds / 60)}m)`);
    } else if (op.op === 'set_custom_workout') {
      const target = nextPlan.days.find((d) => d.date === op.date);
      if (!target || target.stimulusTag === 'race_day') continue;
      const customW = sanitizeAiCustomWorkout(op.workout, {
        idPrefix: `ai_rev_${target.date.replace(/-/g, '')}`,
        fallbackName: `专属定制｜${target.date}`,
      });
      if (!customW) continue;
      const nextDayType: DayType =
        customW.duration_seconds >= 10800
          ? 'long'
          : customW.category === 'recovery' || (customW.category === 'endurance' && customW.normalized_power_pct < 0.72)
            ? 'easy'
            : 'quality';
      target.dayType = nextDayType;
      target.title = customW.name;
      target.workoutId = customW.id;
      target.workout = customW;
      target.stimulusTag = `ai_custom_${customW.category}`;
      target.purpose =
        op.focusNote?.trim() ||
        customW.description ||
        `按你的具体需求原创编排（${Math.round(customW.duration_seconds / 60)}m · NP ${Math.round(
          customW.normalized_power_pct * 100
        )}% FTP）`;
      target.nutrition = recalcDayNutrition(target, nextPlan.input, gender);
      pinnedDates.add(target.date);
      affectedSingleWeeks.add(target.weekIndex);
      appliedChanges.push(`${target.date} 原创定制「${customW.name}」(${Math.round(customW.duration_seconds / 60)}m)`);
    } else if (op.op === 'set_weekday_rule') {
      const wd = Math.round(Number(op.weekday));
      if (!Number.isInteger(wd) || wd < 1 || wd > 7) continue;
      const durMin = Math.max(25, Math.min(360, Math.round(Number(op.durationMin) || 60)));
      const weekFilter = Array.isArray(op.applyWeeks) && op.applyWeeks.length > 0 ? new Set(op.applyWeeks) : null;
      const wdZh = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'][wd];

      if (!weekFilter) {
        // Recurring multi-week rule (e.g. "每周三长骑 / 每周三固定 3h 长坡"):
        // 1) Persist rule WITHOUT locking a single static customWorkout so every week progresses distinctly
        // 2) Re-orchestrate the ENTIRE multi-week schedule holistically via generateRacePlan so every
        //    adjacent day (Tue/Thu recovery, >=48h spaced weekend quality, total weekly hours) re-aligns!
        const nextAvail = Array.from(new Set([...(nextPlan.input.availableDays || []), wd])).sort((a, b) => a - b);
        const nextOverrides: Record<number, WeekdayTrainingRule> = {
          ...(nextPlan.input.weekdayOverrides || {}),
          [wd]: {
            durationMin: durMin,
            focus: op.focus,
            label: op.label,
          },
        };
        const totalOverrideHours = Object.values(nextOverrides).reduce((s, r) => s + (r?.durationMin || 0) / 60, 0);
        const nonOverrideDayCount = Math.max(0, nextAvail.length - Object.keys(nextOverrides).length);
        const minHealthyWeeklyHours = Math.round((totalOverrideHours + nonOverrideDayCount * 0.85) * 2) / 2;

        nextPlan.input = {
          ...nextPlan.input,
          availableDays: nextAvail,
          weeklyHours: Math.max(nextPlan.input.weeklyHours, Math.min(24, minHealthyWeeklyHours)),
          weekdayOverrides: nextOverrides,
        };

        // Snapshot any already-pinned dates from earlier ops in this same batch so they survive regeneration
        const pinnedSnapshots = new Map<string, PlanDayItem>();
        for (const pd of pinnedDates) {
          const found = nextPlan.days.find((d) => d.date === pd);
          if (found) pinnedSnapshots.set(pd, { ...found });
        }

        const reorchestrated = generateRacePlan({
          input: {
            ...nextPlan.input,
            startDate: nextPlan.input.startDate || nextPlan.days[0]?.date,
          },
          catalog,
          gender,
          audit,
          coachMemory,
          recentActivities,
        });
        nextPlan.phases = reorchestrated.phases;
        nextPlan.totalWeeks = reorchestrated.totalWeeks;
        nextPlan.days = reorchestrated.days.map((d) => pinnedSnapshots.get(d.date) || d);

        const updatedCount = nextPlan.days.filter(
          (d) => d.weekday === wd && d.stimulusTag !== 'race_day' && d.stimulusTag !== 'milestone_retest'
        ).length;
        if (updatedCount > 0) {
          const durZh = durMin >= 120 && durMin % 60 === 0 ? `${durMin / 60}h (${durMin}m)` : `${durMin}m`;
          appliedChanges.push(
            `每${wdZh}排入 ${durZh} ${op.label || '周期递进骑行'}（共 ${updatedCount} 周随阶段递进不重样，已全局联动重排全周课表）`
          );
        }
      } else {
        // Single-week / subset-week rule
        let updatedCount = 0;
        for (const d of nextPlan.days) {
          if (d.weekday !== wd) continue;
          if (d.stimulusTag === 'race_day' || d.stimulusTag === 'milestone_retest') continue;
          if (!weekFilter.has(d.weekIndex)) continue;

          const customW = buildTailoredDurationWorkout({
            durationMin: durMin,
            focus: op.focus,
            label: op.label,
            phase: d.phase,
            weekIndex: d.weekIndex,
            customWorkout: op.customWorkout,
            allowStaticCustom: weekFilter.size === 1,
          });
          d.workout = customW;
          d.workoutId = customW.id;
          d.title = customW.name;
          d.dayType =
            customW.duration_seconds >= 10800
              ? 'long'
              : op.focus === 'recovery' || (op.focus === 'endurance' && durMin < 135)
                ? 'easy'
                : 'quality';
          d.stimulusTag = `weekday_rule_${op.focus || 'custom'}`;
          d.purpose = op.label
            ? `已按你的意见将第 ${d.weekIndex} 周${wdZh}调整为「${op.label}」（${Math.round(customW.duration_seconds / 60)}m）`
            : `已按你的意见将第 ${d.weekIndex} 周${wdZh}调整为 ${Math.round(customW.duration_seconds / 60)} 分钟专项骑行`;
          d.nutrition = recalcDayNutrition(d, nextPlan.input, gender);
          pinnedDates.add(d.date);
          affectedSingleWeeks.add(d.weekIndex);
          updatedCount++;
        }

        if (updatedCount > 0) {
          const durZh = durMin >= 120 && durMin % 60 === 0 ? `${durMin / 60}h (${durMin}m)` : `${durMin}m`;
          appliedChanges.push(`第 ${Array.from(weekFilter).join(',')} 周${wdZh}调整为 ${durZh}（同周相邻训练日已联动平衡）`);
        }
      }
    } else if (op.op === 'scale_week_intensity') {
      const wDays = nextPlan.days.filter(
        (d) => d.weekIndex === op.weekIndex && d.workout && d.dayType !== 'rest' && d.stimulusTag !== 'race_day' && d.stimulusTag !== 'milestone_retest'
      );
      const used = getWeekUsedIds(op.weekIndex);
      let count = 0;
      for (const d of wDays) {
        if (op.direction === 'shorter') {
          const capMin = Math.max(30, Math.min(180, op.maxDurationMin || 60));
          const capSec = capMin * 60;
          if ((d.workout?.duration_seconds || 0) <= capSec + 300) continue;
          const catTags =
            d.dayType === 'quality'
              ? ['sweetspot', 'threshold', 'tempo']
              : ['endurance', 'recovery'];
          const picked = matchWorkoutFromCatalog(
            catalog,
            capSec,
            {
              searchTags: catTags,
              minNp: d.dayType === 'quality' ? 0.72 : 0.52,
              maxNp: d.dayType === 'quality' ? 0.88 : 0.72,
            },
            used,
            {
              minDurationSec: 1800,
              maxDurationSec: capSec + 300,
              fallback: () => buildEasyRecoveryWorkout(capSec),
            }
          );
          d.workout = picked;
          d.workoutId = picked.id;
          d.title = picked.name;
          d.dayType = picked.duration_seconds >= 10800 ? 'long' : d.dayType === 'long' ? 'easy' : d.dayType;
          d.purpose = `已按你的时长要求压缩至 ${Math.round(picked.duration_seconds / 60)} 分钟，保留核心训练效率`;
          d.nutrition = recalcDayNutrition(d, nextPlan.input, gender);
          count++;
        } else if (op.direction === 'easier') {
          if (d.dayType !== 'quality' && d.dayType !== 'long') continue;
          const targetSec = Math.min(d.workout!.duration_seconds, d.dayType === 'long' ? 7200 : 3600);
          const isHighIntensity = (d.workout?.normalized_power_pct || 0) >= 0.84;
          const picked = matchWorkoutFromCatalog(
            catalog,
            targetSec,
            isHighIntensity
              ? { searchTags: ['sweetspot', 'tempo'], minNp: 0.72, maxNp: 0.82 }
              : { searchTags: ['recovery', 'endurance'], minNp: 0.5, maxNp: 0.68 },
            used,
            {
              minDurationSec: 2100,
              maxDurationSec: targetSec + 600,
              fallback: () => buildEasyRecoveryWorkout(targetSec),
            }
          );
          d.workout = picked;
          d.workoutId = picked.id;
          d.title = picked.name;
          d.dayType = isHighIntensity ? 'quality' : 'easy';
          d.purpose = `已按你的反馈降阶一档（NP ${Math.round(picked.normalized_power_pct * 100)}% FTP），降低疲劳积累`;
          d.nutrition = recalcDayNutrition(d, nextPlan.input, gender);
          count++;
        } else if (op.direction === 'harder') {
          if (d.dayType !== 'quality') continue;
          const targetSec = Math.max(3600, Math.min(5400, d.workout!.duration_seconds));
          const picked = matchWorkoutFromCatalog(
            catalog,
            targetSec,
            { searchTags: ['threshold', 'vo2max'], minNp: 0.82, maxNp: 0.95 },
            used,
            { minDurationSec: 2700, maxDurationSec: 5400 }
          );
          d.workout = picked;
          d.workoutId = picked.id;
          d.title = picked.name;
          d.purpose = `已按你的意见进阶强化刺激（NP ${Math.round(picked.normalized_power_pct * 100)}% FTP）`;
          d.nutrition = recalcDayNutrition(d, nextPlan.input, gender);
          count++;
        }
      }
      if (count > 0) {
        appliedChanges.push(
          op.direction === 'shorter'
            ? `第 ${op.weekIndex} 周 ${count} 节课表压缩至 ≤${op.maxDurationMin || 60}m`
            : op.direction === 'easier'
              ? `第 ${op.weekIndex} 周 ${count} 节主课强度降一档`
              : `第 ${op.weekIndex} 周 ${count} 节质量课进阶强化`
        );
      }
    }
  }

  // Holistic Intra-Week Rebalancing for single-date / single-week modifications:
  // Because sessions within a week affect each other, re-align unpinned days in every affected week:
  // 1) Never leave an unpinned hard/long day immediately adjacent (±1 day) to a newly pinned hard/long day
  //    (shift its quality stimulus to a >=48h-spaced unpinned easy day, and downgrade the adjacent day to recovery);
  // 2) If a quality day was removed/rested and the week has a >=48h-spaced unpinned easy day, promote it so
  //    weekly stimulus progression isn't lost;
  // 3) Trim redundant unpinned long rides if adding a big pinned ride pushed weekly duration >28% over budget.
  for (const wNum of affectedSingleWeeks) {
    const wDays = nextPlan.days.filter((d) => d.weekIndex === wNum);
    if (wDays.length === 0) continue;
    const phase = wDays[0].phase;
    const used = getWeekUsedIds(wNum);

    const isHardOrLongDay = (d: PlanDayItem) =>
      d.dayType === 'quality' ||
      d.dayType === 'long' ||
      (d.workout?.duration_seconds || 0) >= 8100 ||
      (d.workout?.normalized_power_pct || 0) >= 0.78;

    const isProtectedAnchor = (d: PlanDayItem) =>
      pinnedDates.has(d.date) ||
      d.stimulusTag === 'race_day' ||
      d.stimulusTag === 'milestone_retest' ||
      d.stimulusTag === 'pre_race_openers' ||
      d.stimulusTag === 'pre_race_flush' ||
      d.stimulusTag === 'pre_race_rest' ||
      d.stimulusTag.startsWith('weekday_override_');

    // Step 1: Resolve back-to-back collisions next to pinned hard/long days
    // Respect user's back-to-back preference: if back-to-back is allowed, permit 2-day blocks and ONLY break 3-day streaks!
    const planAllowsB2B = detectBackToBackPreference({
      input: nextPlan.input,
      avail: nextPlan.input.availableDays || [2, 4, 6, 7],
    });
    const pinnedHardDays = wDays.filter((d) => pinnedDates.has(d.date) && isHardOrLongDay(d));
    for (const anchor of pinnedHardDays) {
      for (const neighbor of wDays) {
        if (isProtectedAnchor(neighbor) || !neighbor.workout || neighbor.dayType === 'rest') continue;
        const dayDiff = daysBetween(anchor.date, neighbor.date);
        if (Math.abs(dayDiff) !== 1) continue;
        if (!isHardOrLongDay(neighbor)) continue;
        if (planAllowsB2B) {
          const hardDateSet = new Set(wDays.filter(isHardOrLongDay).map((x) => x.date));
          const nd = neighbor.date;
          const forms3Streak =
            (hardDateSet.has(addDays(nd, -2)) && hardDateSet.has(addDays(nd, -1)) && hardDateSet.has(nd)) ||
            (hardDateSet.has(addDays(nd, -1)) && hardDateSet.has(nd) && hardDateSet.has(addDays(nd, 1))) ||
            (hardDateSet.has(nd) && hardDateSet.has(addDays(nd, 1)) && hardDateSet.has(addDays(nd, 2)));
          if (!forms3Streak) continue;
        }

        const displacedWasQuality = neighbor.dayType === 'quality';
        const displacedWorkout = neighbor.workout;
        const displacedPurpose = neighbor.purpose;
        const displacedTag = neighbor.stimulusTag;

        // Downgrade colliding adjacent neighbor to 45m active recovery / primer
        const recW = matchWorkoutFromCatalog(
          catalog,
          2700,
          { searchTags: ['recovery'], minNp: 0.45, maxNp: 0.62 },
          used,
          { minDurationSec: 2100, maxDurationSec: 3300, fallback: () => buildEasyRecoveryWorkout(2700) }
        );
        neighbor.workout = recW;
        neighbor.workoutId = recW.id;
        neighbor.title = recW.name;
        neighbor.dayType = 'easy';
        neighbor.stimulusTag = dayDiff > 0 ? 'post_hard_recovery' : 'pre_long_primer';
        neighbor.purpose =
          dayDiff > 0
            ? '承接前一日高负荷主课联动调整为主动恢复排酸，避免连续高强度堆叠'
            : '配合次日核心主课联动调整为轻松激活，保留体能储备';
        neighbor.nutrition = recalcDayNutrition(neighbor, nextPlan.input, gender);

        // Relocate the displaced quality stimulus to a >=48h-spaced unpinned easy day in the same week if available
        if (displacedWasQuality && displacedWorkout) {
          const currentHardDates = wDays.filter(isHardOrLongDay).map((x) => x.date);
          const strictQualityDates = wDays
            .filter((x) => x.dayType === 'quality' || pinnedDates.has(x.date))
            .map((x) => x.date);
          const spacedEasy =
            wDays.find(
              (cand) =>
                !isProtectedAnchor(cand) &&
                cand.date !== neighbor.date &&
                cand.dayType === 'easy' &&
                cand.workout &&
                currentHardDates.every((hd) => Math.abs(daysBetween(hd, cand.date)) >= 2)
            ) ||
            wDays.find(
              (cand) =>
                !isProtectedAnchor(cand) &&
                cand.date !== neighbor.date &&
                cand.dayType === 'easy' &&
                cand.workout &&
                strictQualityDates.every((qd) => Math.abs(daysBetween(qd, cand.date)) >= 2)
            );
          if (spacedEasy) {
            spacedEasy.workout = displacedWorkout;
            spacedEasy.workoutId = displacedWorkout.id;
            spacedEasy.title = displacedWorkout.name;
            spacedEasy.dayType = 'quality';
            spacedEasy.stimulusTag = displacedTag;
            spacedEasy.purpose = displacedPurpose;
            spacedEasy.nutrition = recalcDayNutrition(spacedEasy, nextPlan.input, gender);
          }
        }
      }
    }

    // Step 2: If setting a day to rest/recovery left a non-Taper week short on quality stimuli,
    // promote a well-spaced (>=48h from all hard/long days) unpinned easy day using our native goal composer
    if (phase !== 'Taper') {
      const hardCountNow = wDays.filter(isHardOrLongDay).length;
      if (hardCountNow < 2) {
        const currentHardDates = wDays.filter(isHardOrLongDay).map((x) => x.date);
        const spacedEasy = wDays.find(
          (cand) =>
            !isProtectedAnchor(cand) &&
            cand.dayType === 'easy' &&
            cand.workout &&
            currentHardDates.every((hd) => Math.abs(daysBetween(hd, cand.date)) >= (planAllowsB2B ? 1 : 2))
        );
        if (spacedEasy) {
          const revGoalProfile = resolveGoalProfile({
            input: nextPlan.input,
            avail: nextPlan.input.availableDays || [2, 4, 6, 7],
          });
          const composed = composeGoalSpecificQualityWorkout({
            profile: revGoalProfile,
            phase,
            qIdx: hardCountNow,
            weekIndex: Math.max(0, wNum - 1),
            totalWeeks: nextPlan.totalWeeks,
            isDeloadWeek: false,
            targetDurationSec: 3600,
            maxDurationSec: 4500,
            raceName: nextPlan.input.raceName,
            weeklyFocus: nextPlan.input.weeklyFocus,
          });
          spacedEasy.workout = composed.workout;
          spacedEasy.workoutId = composed.workout.id;
          spacedEasy.title = composed.workout.name;
          spacedEasy.dayType = 'quality';
          spacedEasy.stimulusTag = composed.stimulusTag;
          spacedEasy.purpose = `${composed.purpose}（同周训练日变动后联动补齐核心专项刺激）`;
          spacedEasy.nutrition = recalcDayNutrition(spacedEasy, nextPlan.input, gender);
        }
      }
    }

    // Step 3: Rebalance excess weekly volume if a big pinned workout caused an unpinned duplicate long ride to overflow
    const targetWeekSec = nextPlan.input.weeklyHours * 3600 * (phase === 'Taper' ? 0.58 : 1.0);
    const totalWeekSec = wDays.reduce((s, d) => s + (d.workout?.duration_seconds || 0), 0);
    if (totalWeekSec > targetWeekSec * 1.28) {
      const unpinnedLong = wDays.find(
        (d) => !isProtectedAnchor(d) && d.workout && d.workout.duration_seconds >= 7200
      );
      if (unpinnedLong && unpinnedLong.workout) {
        const excessSec = totalWeekSec - Math.round(targetWeekSec * 1.05);
        const trimmedSec = Math.max(
          4200,
          Math.round((unpinnedLong.workout.duration_seconds - excessSec) / 300) * 300
        );
        if (trimmedSec < unpinnedLong.workout.duration_seconds - 900) {
          const trimmedW = matchWorkoutFromCatalog(
            catalog,
            trimmedSec,
            { searchTags: ['endurance', 'tempo'], minNp: 0.6, maxNp: 0.74 },
            used,
            {
              minDurationSec: Math.max(3600, trimmedSec - 600),
              maxDurationSec: trimmedSec + 600,
              fallback: () => buildLongEnduranceWorkout(Math.max(5400, trimmedSec), phase),
            }
          );
          unpinnedLong.workout = trimmedW;
          unpinnedLong.workoutId = trimmedW.id;
          unpinnedLong.title = trimmedW.name;
          unpinnedLong.dayType = trimmedW.duration_seconds >= 10800 ? 'long' : 'easy';
          unpinnedLong.purpose = '配合本周新增大负荷课联动平衡周末有氧时长，稳住总周量不透支';
          unpinnedLong.nutrition = recalcDayNutrition(unpinnedLong, nextPlan.input, gender);
        }
      }
    }
  }

  return {
    plan: enrichPlanWithCoachNotes(nextPlan, { ftp: nextPlan.input.ftp }),
    appliedChanges,
  };
}

/**
 * Instant one-click single-day modification directly from a day card in RacePlanView.
 */
export function applySingleDayQuickAction(params: {
  plan: TrainingPlan;
  date: string;
  action: PlanDayQuickAction;
  catalog: Workout[];
  gender?: 'M' | 'F';
}): { plan: TrainingPlan; summary: string } {
  const { plan, date, action, catalog, gender = 'F' } = params;
  const target = plan.days.find((d) => d.date === date);
  if (!target) {
    return { plan, summary: '未找到对应日期' };
  }

  if (action === 'set_rest') {
    const res = applyPlanRevisionOps({
      plan,
      ops: [{ op: 'set_rest', date, reason: '已按你的操作调整为完全休息日' }],
      catalog,
      gender,
    });
    return { plan: res.plan, summary: res.appliedChanges[0] || `${date} 已改为休息日` };
  }

  if (action === 'downgrade_recovery') {
    const res = applyPlanRevisionOps({
      plan,
      ops: [
        {
          op: 'replace_workout',
          date,
          targetCategory: 'recovery',
          durationMin: 50,
          focusNote: '主动排酸恢复，心率控制在轻松对话区',
        },
      ],
      catalog,
      gender,
    });
    return { plan: res.plan, summary: res.appliedChanges[0] || `${date} 已降阶为恢复课` };
  }

  if (action === 'add_easy') {
    const res = applyPlanRevisionOps({
      plan,
      ops: [
        {
          op: 'replace_workout',
          date,
          targetCategory: 'endurance',
          durationMin: 60,
          focusNote: '轻松有氧加练，保持 Z2 舒适踏频',
        },
      ],
      catalog,
      gender,
    });
    return { plan: res.plan, summary: res.appliedChanges[0] || `${date} 已加练有氧课` };
  }

  // swap_alt: find a fresh alternative workout matching this day's stimulus & approximate duration
  const curW = target.workout;
  const curDurMin = curW ? Math.round(curW.duration_seconds / 60) : 60;
  const inferredCat: 'recovery' | 'endurance' | 'tempo' | 'sweetspot' | 'threshold' | 'vo2max' | 'anaerobic' | 'sprint' =
    target.dayType === 'rest' || target.dayType === 'easy'
      ? curW && curW.normalized_power_pct <= 0.64
        ? 'recovery'
        : 'endurance'
      : target.dayType === 'long'
        ? 'endurance'
        : curW?.category === 'vo2max' || target.stimulusTag.includes('vo2')
          ? 'vo2max'
          : curW?.category === 'anaerobic' || target.stimulusTag.includes('anaerobic')
            ? 'anaerobic'
            : curW?.category === 'sprint' || target.stimulusTag.includes('sprint')
              ? 'sprint'
              : curW?.category === 'threshold' || target.stimulusTag.includes('threshold') || target.stimulusTag.includes('climb')
                ? 'threshold'
                : curW?.category === 'tempo'
                  ? 'tempo'
                  : 'sweetspot';

  const res = applyPlanRevisionOps({
    plan,
    ops: [
      {
        op: 'replace_workout',
        date,
        targetCategory: inferredCat,
        durationMin: curDurMin,
        focusNote: '已从 950+ 课表库为你切换同类型备选课表',
      },
    ],
    catalog,
    gender,
  });
  return { plan: res.plan, summary: res.appliedChanges[0] || `${date} 已更换同类型课表` };
}

function deepClone<T>(val: T): T {
  if (val === undefined || val === null) return val;
  return JSON.parse(JSON.stringify(val)) as T;
}

export function snapshotPlanDay(day: PlanDayItem): NonNullable<PlanDayItem['preReplacementSnapshot']> {
  const coachNote = (day as PlanDayItem & { coachNote?: string }).coachNote;
  return {
    dayType: day.dayType,
    title: day.title,
    purpose: day.purpose,
    stimulusTag: day.stimulusTag,
    workoutId: day.workoutId,
    workout: day.workout ? deepClone(day.workout) : undefined,
    nutrition: deepClone(day.nutrition),
    ...(coachNote !== undefined ? { coachNote } : {}),
  };
}

export function restorePlanDayFromSnapshot(day: PlanDayItem): boolean {
  const snap = day.preReplacementSnapshot;
  if (!snap) return false;
  day.dayType = snap.dayType;
  day.title = snap.title;
  day.purpose = snap.purpose;
  day.stimulusTag = snap.stimulusTag;
  day.workoutId = snap.workoutId;
  day.workout = snap.workout ? deepClone(snap.workout) : undefined;
  day.nutrition = deepClone(snap.nutrition);
  if (snap.coachNote !== undefined) {
    (day as PlanDayItem & { coachNote?: string }).coachNote = snap.coachNote;
  } else {
    delete (day as PlanDayItem & { coachNote?: string }).coachNote;
  }
  delete day.preReplacementSnapshot;
  delete day.replacedByActivityId;
  delete day.replacementReason;
  return true;
}

export function findUndoableReplacementTarget(plan: TrainingPlan | null | undefined): PlanDayItem | null {
  if (!plan || !Array.isArray(plan.days)) return null;
  if (plan.lastAppliedReplacement?.targetDate) {
    const byMeta = plan.days.find(
      (d) => d.date === plan.lastAppliedReplacement!.targetDate && Boolean(d.preReplacementSnapshot)
    );
    if (byMeta) return byMeta;
  }
  return plan.days.find((d) => Boolean(d.preReplacementSnapshot)) || null;
}

/**
 * Selects AI-plan days whose remote Intervals.icu planned workout should be removed when unapplying a plan:
 * - Must have `icuSyncedWorkoutId`
 * - Must be on or after `todayYmd` (never delete past historical dates)
 * - Must have no matching completed ride on that date
 */
export function selectUnriddenIcuSyncedDaysForRemoval(
  days: PlanDayItem[] | undefined,
  activities: ActivityRecord[] | undefined,
  ftp: number,
  todayYmd: string
): PlanDayItem[] {
  if (!Array.isArray(days) || days.length === 0) return [];
  const actsByDate = new Map<string, ActivityRecord[]>();
  for (const act of activities || []) {
    if (!act || typeof act.date !== 'string') continue;
    const list = actsByDate.get(act.date) || [];
    list.push(act);
    actsByDate.set(act.date, list);
  }
  return days.filter((day) => {
    if (!day || !day.icuSyncedWorkoutId) return false;
    if (day.date < todayYmd) return false;
    const matched = findBestActivityMatchForWorkout({
      title: day.title,
      workout: day.workout,
      dayActivities: actsByDate.get(day.date) || [],
      ftp,
    });
    return !matched;
  });
}
