import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { analyzeGpxRoute } from '../utils/gpxAnalyzer';
import { useFuelingSpec } from '../hooks/useFuelingSpec';
import { calculateOnBikeFueling } from '../utils/onBikeFueling';
import { WorkoutBarChart } from './WorkoutBarChart';
import { ConfirmDialog } from './ConfirmDialog';
import {
  CoachBailoutCue,
  CoachChoiceOptionsGrid,
  CoachStatusChipsBar,
  FuelingPlanCard,
  RideReviewCard,
  WeekPlanCard,
} from './coach/CoachStructuredCards';
import type {
  AthleteProfile,
  CoachChatWeekPlanCardData,
  CoachGoalMode,
  GpxRouteProfile,
  GpxSpecialtyRecommendation,
  HexagonDimensionKey,
  PlanChatMessage,
  PlanDayItem,
  PlanDayQuickAction,
  PlanPhase,
  RacePlanInput,
  RaceType,
  TrainingAudit30d,
  TrainingPlan,
  WeeklyFreeFocus,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import {
  DAY_TYPE_LABELS_I18N,
  PLAN_PHASE_LABELS_I18N,
  RACE_TYPE_LABELS_I18N,
  WEEKDAY_SHORT_I18N,
  getDimensionLabel,
  translateRiderType,
  type Locale,
  useI18n,
} from '../i18n';

interface RacePlanViewProps {
  profile: AthleteProfile;
  activePlan: TrainingPlan | null;
  icuConnected: boolean;
  embedded?: boolean;
  coachPreset?: {
    limiter?: HexagonDimensionKey;
    durationWeeks?: number;
    autoGenerate?: boolean;
    nonce: number;
  } | null;
  onPlanUpdated: (plan: TrainingPlan) => void;
  onGoCalendar?: (appliedToastText?: string) => void;
  onEditWorkoutInCustomForm: (workout: Workout) => void;
  onSelectWorkout?: (workout: Workout, defaultDate?: string) => void;
  onOpenPro: (trigger?: string) => void;
  onGoConnect: () => void;
}

const MODE_OPTIONS: Array<{
  mode: CoachGoalMode;
  title: string;
  titleEn: string;
  subtitle: string;
  subtitleEn: string;
}> = [
  {
    mode: 'improvement',
    title: '4 周短板提瓦',
    titleEn: '4-Wk Build',
    subtitle: '4–8 周 · Day 28 复测',
    subtitleEn: '4–8 wk · Day 28 retest',
  },
  {
    mode: 'weekly_free',
    title: '自由排本周',
    titleEn: 'This Week',
    subtitle: '7 天灵活排课',
    subtitleEn: '7-day block',
  },
  {
    mode: 'race',
    title: '刷赛段 / 备赛',
    titleEn: 'Race / Segment PR',
    subtitle: 'GPX 路书',
    subtitleEn: 'GPX ready',
  },
];

const WEEKLY_FREE_FOCUSES: Array<{
  key: WeeklyFreeFocus;
  label: string;
  labelEn: string;
  planName: string;
  planNameEn: string;
}> = [
  {
    key: 'balanced',
    label: '综合保持',
    labelEn: 'Balanced',
    planName: '本周综合自由训练',
    planNameEn: 'This Week Balanced Training',
  },
  {
    key: 'endurance',
    label: '有氧耐力',
    labelEn: 'Aerobic Endurance',
    planName: '本周稳态有氧训练',
    planNameEn: 'This Week Aerobic Endurance',
  },
  {
    key: 'climbing',
    label: '爬坡节奏',
    labelEn: 'Climbing',
    planName: '本周爬坡专项训练',
    planNameEn: 'This Week Climbing Focus',
  },
  {
    key: 'threshold',
    label: '阈值推进',
    labelEn: 'Threshold',
    planName: '本周阈值推进训练',
    planNameEn: 'This Week Threshold Push',
  },
  {
    key: 'recovery',
    label: '恢复排酸',
    labelEn: 'Recovery',
    planName: '本周主动恢复排酸',
    planNameEn: 'This Week Active Recovery',
  },
];

const RACE_PRESETS: Array<{
  type: RaceType;
  label: string;
  labelEn: string;
  name: string;
  nameEn: string;
  distanceKm: number;
  elevationM: number;
}> = [
  {
    type: 'climb',
    label: '刷爬坡赛段 PR',
    labelEn: 'Hill Climb PR',
    name: '核心爬坡赛段挑战',
    nameEn: 'Key Hill Climb Challenge',
    distanceKm: 25,
    elevationM: 950,
  },
  {
    type: 'gran_fondo',
    label: '长距离格兰芬多',
    labelEn: 'Gran Fondo',
    name: '格兰芬多耐力赛',
    nameEn: 'Gran Fondo Endurance Event',
    distanceKm: 110,
    elevationM: 1600,
  },
  {
    type: 'lake_endurance',
    label: '平路巡航 / ITT',
    labelEn: 'Flat Endurance / ITT',
    name: '高速巡航计时赛',
    nameEn: 'Fast Flat Endurance / TT',
    distanceKm: 80,
    elevationM: 380,
  },
  {
    type: 'criterium',
    label: '起伏绕圈拉扯',
    labelEn: 'Criterium',
    name: '绕圈起伏变速赛',
    nameEn: 'Rolling Criterium Race',
    distanceKm: 48,
    elevationM: 260,
  },
];

const LIMITER_OPTIONS: Array<{
  key: HexagonDimensionKey;
  short: string;
  shortEn: string;
  planTitle: string;
  planTitleEn: string;
}> = [
  {
    key: 'threshold',
    short: 'FTP 阈值',
    shortEn: 'Threshold (FTP)',
    planTitle: 'FTP 乳酸阈值突破计划',
    planTitleEn: 'FTP Threshold Build Plan',
  },
  {
    key: 'climbing',
    short: '爬坡专项',
    shortEn: 'Climbing',
    planTitle: '爬坡功重比与扭矩提升计划',
    planTitleEn: 'Climbing W/kg & Torque Plan',
  },
  {
    key: 'vo2max',
    short: 'VO2max 摄氧',
    shortEn: 'VO2max',
    planTitle: '5m 最大摄氧天花板突破计划',
    planTitleEn: '5m VO2max Ceiling Plan',
  },
  {
    key: 'durability',
    short: '长距离耐久',
    shortEn: 'Durability',
    planTitle: '长距离有氧抗衰减提升计划',
    planTitleEn: 'Aerobic Durability Plan',
  },
  {
    key: 'anaerobic',
    short: '无氧能力',
    shortEn: 'Anaerobic',
    planTitle: '1m 无氧拉扯与清酸强化计划',
    planTitleEn: '1m Anaerobic Capacity Plan',
  },
  {
    key: 'sprint',
    short: '冲刺爆发',
    shortEn: 'Sprint',
    planTitle: '神经肌肉高踏频冲刺提升计划',
    planTitleEn: 'Neuromuscular Sprint Plan',
  },
];

const IMPROVEMENT_WEEK_OPTIONS = [4, 6, 8] as const;
const FREE_VISIBLE_DIM_KEYS = new Set<HexagonDimensionKey>(['threshold', 'durability']);

const PHASE_TAB_ZH: Record<PlanPhase, string> = {
  Capacity: '基础期',
  Specificity: '强化期',
  Simulation: '模拟期',
  Taper: '减量期',
};

const PHASE_TAB_EN: Record<PlanPhase, string> = {
  Capacity: 'Base',
  Specificity: 'Build',
  Simulation: 'Peak',
  Taper: 'Taper',
};

const PHASE_FULL_EN: Record<PlanPhase, string> = {
  Capacity: 'Base / Capacity',
  Specificity: 'Build / Specificity',
  Simulation: 'Peak / Simulation',
  Taper: 'Taper',
};

const WEEKDAY_LABELS = [
  [1, '周一', '一', 'M'],
  [2, '周二', '二', 'T'],
  [3, '周三', '三', 'W'],
  [4, '周四', '四', 'T'],
  [5, '周五', '五', 'F'],
  [6, '周六', '六', 'S'],
  [7, '周日', '日', 'S'],
] as const;

const CJK_RE = /[\u4e00-\u9fa5]/;
const hasCjk = (value?: string | null): boolean => Boolean(value && CJK_RE.test(value));

const STATUS_TAG_EN: Record<string, string> = {
  稳定积累: 'Steady Build',
  待同步数据: 'Awaiting Sync',
  近期休整复骑: 'Returning from Rest',
  近期负荷偏高: 'Elevated Recent Load',
  高强度频次偏密: 'High-Intensity Dense',
  耐力底座扎实: 'Solid Aerobic Base',
  稳步建设期: 'Progressive Base',
};

const ARCHETYPE_EN: Record<string, string> = {
  weekday_heavy: 'Weekday-Loaded',
  dual_weekend_block: 'Back-to-Back Weekend Block',
  weekend_anchored: 'Compact Weekday + Long Weekend',
  balanced_all_week: 'Balanced All-Week Volume',
};

function localizeStatusTag(tag: string, isEn: boolean): string {
  if (!isEn || !hasCjk(tag)) return tag;
  return STATUS_TAG_EN[tag] || 'Steady Build';
}

function localizeArchetypeLabel(
  archetype: TrainingAudit30d['habitProfile'] extends infer H
    ? H extends { archetype: infer A }
      ? A | undefined
      : undefined
    : undefined,
  label: string,
  isEn: boolean
): string {
  if (!isEn || !hasCjk(label)) return label;
  if (archetype && ARCHETYPE_EN[archetype]) return ARCHETYPE_EN[archetype];
  return 'Consistent Schedule';
}

function localizeHabitSummary(
  hp: NonNullable<TrainingAudit30d['habitProfile']>,
  isEn: boolean
): string {
  if (!isEn || !hasCjk(hp.habitSummary)) return hp.habitSummary;
  const wkday = formatHm(hp.typicalWeekdaySessionMin);
  const wknd = formatHm(hp.typicalWeekendSessionMin);
  const maxWkndMin = Math.max(hp.perWeekdayTypicalMin[6] || 0, hp.perWeekdayTypicalMin[7] || 0, hp.typicalWeekendSessionMin);
  const wkndRange =
    hp.dualLongWeekendHabit && hp.p75WeekendTotalHours > hp.avgWeekendTotalHours + 0.6
      ? `${hp.avgWeekendTotalHours.toFixed(1)}–${hp.p75WeekendTotalHours.toFixed(1)}h`
      : `${Math.max(hp.avgWeekendTotalHours, hp.p75WeekendTotalHours).toFixed(1)}h`;
  if (hp.archetype === 'weekday_heavy') {
    return `Weekdays ~${wkday}/ride (${100 - hp.weekendVolumeSharePct}% vol) · Weekend easy ~${wknd}`;
  }
  if (hp.archetype === 'dual_weekend_block') {
    return `Weekdays ~${wkday}/ride · Back-to-back weekend ${wkndRange}`;
  }
  if (hp.archetype === 'weekend_anchored') {
    return `Weekdays ~${wkday}/ride · Weekend long ride ~${formatHm(maxWkndMin)}`;
  }
  return `Balanced (weekdays ~${wkday} · weekend ~${wknd})`;
}

function localizeBucketLabel(label: string, isEn: boolean): string {
  if (!isEn || !hasCjk(label)) return label;
  const mWeek = label.match(/(\d+)\s*周前/);
  if (mWeek) return `${mWeek[1]}w ago`;
  if (label === '本周' || label === '近1周') return 'This wk';
  if (label === '本月' || label === '近1月') return 'This mo';
  const mNumWeek = label.match(/第?\s*(\d+)\s*周/);
  if (mNumWeek) return `W${mNumWeek[1]}`;
  const mMonth = label.match(/(\d{1,2})\s*月/);
  if (mMonth) {
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return names[Math.max(0, Math.min(11, Number(mMonth[1]) - 1))];
  }
  return label.replace(/[\u4e00-\u9fa5]+/g, '').trim() || 'Period';
}

function localizePhaseTab(phase: PlanPhase | undefined, isEn: boolean): string {
  if (!phase) return '';
  return isEn ? PHASE_TAB_EN[phase] || PLAN_PHASE_LABELS_I18N[phase].en || phase : PHASE_TAB_ZH[phase] || phase;
}

function localizePhaseLabel(phase: PlanPhase, serverLabel: string, isEn: boolean): string {
  if (!isEn || !hasCjk(serverLabel)) return serverLabel;
  return PHASE_FULL_EN[phase] || PLAN_PHASE_LABELS_I18N[phase].en || phase;
}

function localizePhaseFocus(phase: PlanPhase, focus: string, isEn: boolean): string {
  if (!isEn || !hasCjk(focus)) return focus;
  const map: Record<PlanPhase, string> = {
    Capacity: 'Build aerobic base, mitochondrial density, and sustainable Sweet Spot volume.',
    Specificity: 'Target race-specific power zones, Threshold durability, and VO2max ceiling.',
    Simulation: 'Rehearse pacing, fueling (60–90 g/h), and late-ride fatigue resistance.',
    Taper: 'Reduce volume 40–55% while retaining short openers for peak race freshness.',
  };
  return map[phase];
}

function localizeGpxTerrain(archetype: string | undefined, isEn: boolean): string {
  if (!archetype) return '';
  if (!isEn || !hasCjk(archetype)) return archetype;
  if (archetype.includes('计时') || /ITT/i.test(archetype)) return 'Individual Time Trial (ITT)';
  if (archetype.includes('格兰芬多')) return 'Multi-Climb Gran Fondo';
  if (archetype.includes('爬坡')) return 'Hill Climb Specialty';
  if (archetype.includes('绕圈')) return 'Rolling Criterium';
  if (archetype.includes('平路') || archetype.includes('巡航')) return 'Flat / Rolling Endurance';
  return 'Course Profile Match';
}

function localizePlanName(plan: TrainingPlan, isEn: boolean): string {
  const raw = plan.input.raceName;
  if (!isEn || !hasCjk(raw)) return raw;
  const { goalMode, weeklyFocus, targetLimiter, raceType, gpxProfile } = plan.input;
  if (goalMode === 'weekly_free') {
    const match = WEEKLY_FREE_FOCUSES.find((f) => f.key === weeklyFocus);
    return match?.planNameEn || 'This Week Training Plan';
  }
  if (goalMode === 'improvement') {
    const match = LIMITER_OPTIONS.find((o) => o.key === targetLimiter);
    return `${match?.shortEn || 'Performance'} ${plan.totalWeeks}-Week Build`;
  }
  if (gpxProfile?.routeName && !hasCjk(gpxProfile.routeName)) return gpxProfile.routeName;
  const preset = RACE_PRESETS.find((p) => p.type === raceType);
  return preset?.nameEn || `${RACE_TYPE_LABELS_I18N[raceType].en} Plan`;
}

function localizeDayBadge(dayType: PlanDayItem['dayType'], isEn: boolean): string {
  if (!isEn) {
    return dayType === 'quality'
      ? '质量课'
      : dayType === 'long'
        ? '≥3h 长骑'
        : dayType === 'easy'
          ? '有氧/恢复'
          : '休息/力量';
  }
  if (dayType === 'quality') return 'Quality';
  if (dayType === 'long') return '≥3h Long Ride';
  if (dayType === 'easy') return 'Easy / Recovery';
  return 'Rest / Strength';
}

const STIMULUS_EN_MAP: Record<string, { title: string; purpose: string }> = {
  race_day: {
    title: 'Goal Event / Target Day',
    purpose: 'Execute pacing plan, hit fueling targets, and ride to feel on decisive segments.',
  },
  sweetspot: {
    title: 'Sweet Spot Aerobic Capacity',
    purpose: 'Build sustainable aerobic power and fat oxidation with high fatigue efficiency.',
  },
  sweetspot_base: {
    title: 'Sweet Spot Lactate Clearance',
    purpose: 'Raise aerobic clearance rate to back up repeated anaerobic surges.',
  },
  sweetspot_cap: {
    title: 'Sweet Spot Base Volume',
    purpose: 'Expand stroke volume and aerobic base ahead of higher-intensity blocks.',
  },
  sweetspot_keep: {
    title: 'Sweet Spot Maintenance',
    purpose: 'Keep aerobic threshold sharp while focusing on top-end work.',
  },
  threshold_climb: {
    title: 'Climbing Threshold Intervals',
    purpose: 'Develop 15–20 min steady climbing tolerance and low-cadence torque.',
  },
  threshold: {
    title: 'Sustained Threshold (FTP)',
    purpose: 'Hold steady FTP effort cleanly with controlled breathing and cadence.',
  },
  over_under: {
    title: 'Threshold Over-Unders',
    purpose: 'Adapt to grade spikes and group accelerations while clearing lactate at tempo.',
  },
  over_under_surge: {
    title: 'Surge + Threshold Recovery',
    purpose: 'Recover at threshold power right after hard attacks without dropping to Z1.',
  },
  vo2: {
    title: 'VO2max Repeats',
    purpose: 'Raise aerobic ceiling and steep-climb power output.',
  },
  vo2_sharp: {
    title: 'Sharp VO2max Maintenance',
    purpose: 'Keep high-end responsiveness fresh before peak simulation.',
  },
  microburst: {
    title: '30/15 Microbursts',
    purpose: 'Simulate repeated corner exits, surges, and quick recovery.',
  },
  microburst_30_15: {
    title: '30/15 On/Off Intervals',
    purpose: 'Train rapid aerobic-anaerobic transitions across repeated efforts.',
  },
  anaerobic: {
    title: 'Anaerobic Capacity Repeats',
    purpose: 'Build 30s–1m surge repeatability and buffering tolerance.',
  },
  anaerobic_1m: {
    title: '1m Anaerobic Capacity',
    purpose: "Expand W' anaerobic work capacity and lactate tolerance.",
  },
  anaerobic_prep: {
    title: 'Anaerobic Prep Intervals',
    purpose: 'Prime phosphocreatine recovery for sprint and surge blocks.',
  },
  sprint: {
    title: 'Sprint Power Opener',
    purpose: 'Sharpen high-cadence neuromuscular snap and sprint finish speed.',
  },
  max_sprint: {
    title: '10–15s Peak Sprints',
    purpose: 'Lift peak neuromuscular torque and seated-to-standing transition.',
  },
  race_finish: {
    title: 'Threshold-to-Sprint Finish',
    purpose: 'Simulate high-speed lead-outs followed by an all-out final sprint.',
  },
  leadout_sim: {
    title: 'Lead-Out & Sprint Sim',
    purpose: 'Hold final 15s sprint output under elevated baseline fatigue.',
  },
  cadence_neuro: {
    title: 'High-Cadence Neuromuscular + Base',
    purpose: 'Unlock 110+ rpm leg speed while keeping aerobic Sweet Spot volume steady.',
  },
  climb_sim: {
    title: 'Long Climb Race Sim',
    purpose: 'Rehearse target pacing, fueling, and late-climb heart rate control.',
  },
  fondo_sim: {
    title: 'Endurance Pace + Late Tempo',
    purpose: 'Practice 60–90 g/h carb fueling and late-ride durability.',
  },
  tt_sim: {
    title: 'Steady Cruise / TT Sim',
    purpose: 'Dial in aero pacing, hydration, and even power splits.',
  },
  crit_sim: {
    title: 'Criterium Race Sim',
    purpose: 'Combine high baseline speed with repeated anaerobic surges and finish sprints.',
  },
  attack_sim: {
    title: 'Repeated Breakaway Sim',
    purpose: 'Test durability across multiple 1m high-power surges.',
  },
  gpx_sim: {
    title: '1:1 GPX Course Simulation',
    purpose: 'Mirror target route climbs, duration, and pacing demands.',
  },
  tempo: {
    title: 'Steady Tempo Cruise',
    purpose: 'Build aerodynamic economy and sustained Z3 cruise power.',
  },
  tempo_flush: {
    title: 'Aerobic Tempo Consolidation',
    purpose: 'Reinforce aerobic efficiency between quality blocks.',
  },
  openers: {
    title: 'Pre-Race Openers',
    purpose: 'Volume down 45% with 3–4 short efforts to stay sharp and fresh.',
  },
};

function localizeDayTitle(day: PlanDayItem, isEn: boolean): string {
  if (!isEn || !hasCjk(day.title)) return day.title;
  if (day.stimulusTag === 'race_day') return STIMULUS_EN_MAP.race_day.title;
  if (day.dayType === 'rest') {
    return day.title.includes('力量') ? 'Rest & Strength Work' : 'Rest & Recovery';
  }
  if (day.workout?.name && !hasCjk(day.workout.name)) {
    return day.workout.name;
  }
  if (STIMULUS_EN_MAP[day.stimulusTag]) return STIMULUS_EN_MAP[day.stimulusTag].title;
  if (day.dayType === 'long') return day.title.includes('爬坡') ? 'Long Climbing Endurance' : 'Long Aerobic Endurance Ride';
  if (day.dayType === 'easy') return day.title.includes('恢复') ? 'Active Recovery Spin (Z1)' : 'Aerobic Endurance Ride (Z2)';
  return 'Structured Quality Session';
}

function localizeDayPurpose(day: PlanDayItem, isEn: boolean): string {
  if (!isEn || !hasCjk(day.purpose)) return day.purpose;
  if (STIMULUS_EN_MAP[day.stimulusTag]) return STIMULUS_EN_MAP[day.stimulusTag].purpose;
  if (day.dayType === 'rest') {
    return day.title.includes('力量')
      ? 'Core and lower-body strength work; keep legs fresh for upcoming quality rides.'
      : 'Full recovery, hydration, mobility, and sleep to consolidate training adaptations.';
  }
  if (day.dayType === 'long') {
    return 'Steady Z2 endurance to build durability. Practice 60–90 g carbs/hr on rides over 90 min.';
  }
  if (day.dayType === 'easy') {
    return 'Keep effort strictly easy (Z1–Z2) to promote blood flow and absorb recent training load.';
  }
  return 'Focus on target zone execution, steady cadence, and controlled recovery intervals.';
}

function localizeNutritionNoteTitle(n: PlanDayItem['nutrition'], isEn: boolean): string {
  if (!isEn || !hasCjk(n.icuNoteTitle)) return n.icuNoteTitle;
  return `Nutrition | ${n.totalLowKcal}–${n.totalHighKcal} kcal (${DAY_TYPE_LABELS_I18N[n.dayType].en})`;
}

function localizeNutritionNoteBody(n: PlanDayItem['nutrition'], isEn: boolean): string {
  if (!isEn || !hasCjk(n.icuNoteBody)) return n.icuNoteBody;
  const lines = [
    n.dayType === 'rest'
      ? `Basis: Rest day (baseline ${n.nonTrainingLowKcal}–${n.nonTrainingHighKcal} kcal + recovery margin, est.)`
      : `Basis: Baseline ${n.nonTrainingLowKcal}–${n.nonTrainingHighKcal} kcal + ~${n.trainingKj} kJ riding load`,
    `Calories: ${n.totalLowKcal}–${n.totalHighKcal} kcal (est.)`,
    `Carbs: ${n.carbLowG}–${n.carbHighG} g (${n.carbLowGPerKg}–${n.carbHighGPerKg} g/kg)`,
    `Protein: ${n.proteinLowG}–${n.proteinHighG} g (1.6–2.0 g/kg)`,
    `Fat: ${n.fatLowG}–${n.fatHighG} g`,
  ];
  if (n.longRideRuleApplied || n.dayType === 'quality' || n.dayType === 'long') {
    lines.push(
      'On-bike fueling: 60–90 g carbs/hr (counted toward daily total); 60–80 g carbs 2–3h pre-ride; 60–80 g carbs + 20–30 g protein within 1h post-ride.'
    );
  } else if (n.dayType === 'easy') {
    lines.push('On-bike fueling: No heavy carb loading needed under 90 min; normal balanced post-ride meal.');
  }
  return lines.join('\n');
}

function localizeDynamicAlert(
  alert: NonNullable<TrainingPlan['dynamicAdjustmentAlert']>,
  isEn: boolean
): string {
  if (!isEn || !hasCjk(alert.suggestedAction)) return alert.suggestedAction;
  switch (alert.reasonType) {
    case 'same_day':
      return `Hard effort logged on ${alert.activityDate} — consider swapping ${alert.targetReplaceDate} to an easy recovery ride.`;
    case 'back_to_back':
      return `Back-to-back load detected (${alert.activityDate}) — downgrade ${alert.targetReplaceDate} to Z1/Z2 recovery to manage fatigue.`;
    case 'heavy_load_48h':
      return `Elevated 48h load from ${alert.activityDate} — swap ${alert.targetReplaceDate} to an easy aerobic spin.`;
    case 'weekly_quota':
      return `Weekly quality quota already met (${alert.activityDate}) — replace ${alert.targetReplaceDate} with steady Z2 endurance.`;
    default:
      return `Recent ride (${alert.activityDate}) added significant load — consider swapping ${alert.targetReplaceDate} to easy recovery.`;
  }
}

function localizePlanBriefFallback(plan: TrainingPlan): string {
  const modeLabel =
    plan.input.goalMode === 'weekly_free'
      ? 'This 7-day flexible schedule'
      : plan.input.goalMode === 'improvement'
        ? `This ${plan.totalWeeks}-week limiter build`
        : `This ${plan.totalWeeks}-week event plan`;
  const phaseStr = plan.phases
    .map((p) => `${PHASE_FULL_EN[p.phase] || p.phase} (${p.weeks}w)`)
    .join(' → ');
  const gpxNote = plan.input.gpxProfile
    ? ` Key sessions mirror "${plan.input.gpxProfile.routeName}" (${plan.input.gpxProfile.distanceKm} km / ↗${plan.input.gpxProfile.elevationGainM} m).`
    : '';
  return `${modeLabel} targets ~${plan.input.weeklyHours}h/week across ${plan.input.availableDays.length} riding days${
    plan.phases.length > 0 ? `: ${phaseStr}` : ''
  }.${gpxNote} Keep easy days genuinely easy (Z1–Z2) and fuel quality/long rides at 60–90 g carbs/hr.`;
}

function localizeAssistantFallback(
  m: PlanChatMessage,
  opts: {
    goalMode: CoachGoalMode;
    weeklyHours: number;
    gpxProfile: GpxRouteProfile | null;
    isEn: boolean;
  }
): string {
  if (!opts.isEn || !hasCjk(m.content)) return m.content;
  if (opts.gpxProfile && opts.goalMode === 'race') {
    const g = opts.gpxProfile;
    const climbInfo =
      g.climbs.length > 0
        ? `${g.climbs.length} key climb${g.climbs.length > 1 ? 's' : ''} (steepest ${g.maxGradePct}% max)`
        : 'rolling/flat terrain';
    const torqueNote = g.lowCadenceTorqueNeeded ? ' Low-cadence torque work is recommended.' : '';
    return `Loaded "${g.routeName}" (${g.distanceKm} km, ↗${g.elevationGainM} m, est. ${formatHm(g.estimatedFinishMin)}, ~${g.estimatedWorkKj} kJ) featuring ${climbInfo}.${torqueNote} Share your goal (PR push vs. steady finish) and weekly hours (${opts.weeklyHours}h/wk) to finalize the plan.`;
  }
  if (m.readyToGenerate) {
    return `Your parameters are synced (~${opts.weeklyHours}h/wk). You're ready to generate the schedule below, or tell me any constraints to adjust first.`;
  }
  if (m.recommendGpxUpload) {
    return `Got it! For segment PRs or events, uploading the .GPX route helps tailor climb pacing and a 1:1 course simulation. Share your target date and weekly hours anytime.`;
  }
  return `Parameters updated (~${opts.weeklyHours}h/wk). Let me know if you want to adjust riding days, duration limits, or training focus before generating.`;
}

function localizeErrorMsg(msg: string | undefined, fallbackEn: string, isEn: boolean): string {
  if (!isEn) return msg || '';
  if (!msg || hasCjk(msg)) return fallbackEn;
  return msg;
}

function defaultFutureDate(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatHm(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = Math.round(totalMin % 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function GpxElevationSvg({ gpx, isEn }: { gpx: GpxRouteProfile; isEn: boolean }) {
  const pts = gpx.profilePoints;
  if (!pts || pts.length < 2) return null;

  const width = 460;
  const height = 84;
  const padX = 4;
  const padTop = 8;
  const padBot = 14;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBot;

  const maxKm = Math.max(0.5, pts[pts.length - 1][0]);
  const minE = gpx.minEleM;
  const maxE = Math.max(minE + 30, gpx.maxEleM);
  const eleSpan = maxE - minE;

  const toX = (km: number) => padX + (Math.max(0, Math.min(maxKm, km)) / maxKm) * plotW;
  const toY = (ele: number) => padTop + plotH - ((ele - minE) / eleSpan) * plotH;
  const baseY = padTop + plotH;

  const lineCoords = pts.map(([km, ele]) => `${toX(km).toFixed(1)},${toY(ele).toFixed(1)}`);
  const areaPoints = `${toX(0).toFixed(1)},${baseY.toFixed(1)} ${lineCoords.join(' ')} ${toX(maxKm).toFixed(1)},${baseY.toFixed(1)}`;
  const polylinePoints = lineCoords.join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-[76px] block select-none"
      role="img"
      aria-label={isEn ? `${gpx.routeName} elevation profile` : `${gpx.routeName} 海拔地形剖面图`}
    >
      <line x1={padX} y1={baseY} x2={width - padX} y2={baseY} stroke="#E5E5E0" strokeWidth={1} />
      <polygon points={areaPoints} fill="rgba(24, 24, 27, 0.06)" />

      {gpx.climbs.map((c) => {
        const sub = pts.filter(([km]) => km >= c.startKm - 0.15 && km <= c.endKm + 0.15);
        if (sub.length < 2) return null;
        const subLine = sub.map(([km, ele]) => `${toX(km).toFixed(1)},${toY(ele).toFixed(1)}`);
        const subArea = `${toX(sub[0][0]).toFixed(1)},${baseY.toFixed(1)} ${subLine.join(' ')} ${toX(sub[sub.length - 1][0]).toFixed(1)},${baseY.toFixed(1)}`;
        return (
          <g key={c.index}>
            <polygon points={subArea} fill="rgba(217, 78, 31, 0.18)" />
            <polyline
              points={subLine.join(' ')}
              fill="none"
              stroke="#D94E1F"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        );
      })}

      <polyline
        points={polylinePoints}
        fill="none"
        stroke="#3F3F46"
        strokeWidth={1.35}
        strokeLinejoin="round"
        strokeOpacity={0.65}
      />

      <text x={padX + 1} y={height - 2} fontSize="9.5" fill="#A1A1AA">
        0 km
      </text>
      <text x={width / 2} y={height - 2} textAnchor="middle" fontSize="9.5" fill="#A1A1AA">
        {Math.round(maxKm / 2)} km · {isEn ? `Max ${gpx.maxEleM}m` : `最高 ${gpx.maxEleM}m`}
      </text>
      <text x={width - padX - 1} y={height - 2} textAnchor="end" fontSize="9.5" fill="#A1A1AA">
        {gpx.distanceKm} km
      </text>
    </svg>
  );
}

export function RacePlanView({
  profile,
  activePlan,
  icuConnected,
  embedded = false,
  coachPreset = null,
  onPlanUpdated,
  onGoCalendar,
  onEditWorkoutInCustomForm,
  onSelectWorkout,
  onOpenPro,
  onGoConnect,
}: RacePlanViewProps) {
  const { locale, isEn, pick } = useI18n();
  const [gelSpec] = useFuelingSpec();
  const gpxInputId = useId();
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  const [goalMode, setGoalMode] = useState<CoachGoalMode>(
    activePlan?.input.goalMode || 'improvement'
  );
  const [weeklyFocus, setWeeklyFocus] = useState<WeeklyFreeFocus>(
    activePlan?.input.weeklyFocus || 'balanced'
  );
  const [targetLimiter, setTargetLimiter] = useState<HexagonDimensionKey>(
    activePlan?.input.targetLimiter || 'threshold'
  );
  const [durationWeeks, setDurationWeeks] = useState<number>(() => {
    const raw = activePlan?.input.durationWeeks;
    return raw && raw >= 4 && raw <= 8 ? raw : 4;
  });

  const [raceType, setRaceType] = useState<RaceType>(activePlan?.input.raceType || 'climb');
  const [raceName, setRaceName] = useState(
    activePlan?.input.raceName || (isEn ? 'Threshold (FTP) 4-Week Build' : 'FTP 阈值 4 周定向突破')
  );
  const [raceDate, setRaceDate] = useState(activePlan?.input.raceDate || defaultFutureDate(42));
  const [distanceKm, setDistanceKm] = useState(activePlan?.input.distanceKm || 35);
  const [elevationM, setElevationM] = useState(activePlan?.input.elevationM || 950);
  const [weeklyHours, setWeeklyHours] = useState(activePlan?.input.weeklyHours || 7.5);
  const [availableDays, setAvailableDays] = useState<number[]>(
    activePlan?.input.availableDays || [2, 4, 6, 7]
  );
  const [strengthDays, setStrengthDays] = useState<number[]>(
    activePlan?.input.strengthDays || []
  );
  const [weekendHardRide, setWeekendHardRide] = useState(
    activePlan?.input.weekendHardRide ?? false
  );
  const [allowBackToBack, setAllowBackToBack] = useState<boolean | undefined>(
    activePlan?.input.allowBackToBack
  );
  const [stimulusEmphasis, setStimulusEmphasis] = useState(
    activePlan?.input.stimulusEmphasis
  );
  const [weekdayOverrides, setWeekdayOverrides] = useState(
    activePlan?.input.weekdayOverrides
  );
  const [coachNotes, setCoachNotes] = useState(activePlan?.input.coachNotes || '');
  const [showManualRaceMeta, setShowManualRaceMeta] = useState(false);

  // Real-time GPX route terrain state & matched specialty workouts
  const [gpxProfile, setGpxProfile] = useState<GpxRouteProfile | null>(
    activePlan?.input.gpxProfile || null
  );
  const [gpxRecs, setGpxRecs] = useState<GpxSpecialtyRecommendation[]>([]);
  const [gpxRecsLoading, setGpxRecsLoading] = useState(false);
  const [gpxError, setGpxError] = useState<string | null>(null);
  const [gpxDragActive, setGpxDragActive] = useState(false);
  const rawGpxXmlRef = useRef<{ xml: string; fileName: string } | null>(null);

  // Plan feedback revision & single-day quick tweak states
  const [reviseInput, setReviseInput] = useState('');
  const [revisingPlan, setRevisingPlan] = useState(false);
  const [revisionBanner, setRevisionBanner] = useState<{
    reply: string;
    changesSummary: string[];
    weekPlan?: CoachChatWeekPlanCardData | null;
  } | null>(null);
  const [busyDayDate, setBusyDayDate] = useState<string | null>(null);
  const [pendingPlanOptByIdx, setPendingPlanOptByIdx] = useState<Record<number, string>>({});
  const [chosenPlanOptByIdx, setChosenPlanOptByIdx] = useState<Record<number, string>>({});

  // 90-day + 30-day physiological ability, volume & limiter assessment
  const [audit30d, setAudit30d] = useState<TrainingAudit30d | null>(null);
  const [auditLoading, setAuditLoading] = useState(true);
  const [auditExpanded, setAuditExpanded] = useState(false);

  const buildWelcomeMsg = (
    audit?: TrainingAudit30d | null,
    mode: CoachGoalMode = goalMode,
    hasGpx = Boolean(gpxProfile),
    targetLocale: Locale = locale
  ): PlanChatMessage => {
    const en = targetLocale === 'en';
    const w90 = audit?.window90d;
    const ab = audit?.abilityProfile;
    const hp = audit?.habitProfile;
    const hasRides = Boolean(audit && (w90 ? w90.totalRides : audit.totalRides) > 0);
    if (en) {
      const habitNote = hp ? `, ${localizeHabitSummary(hp, true)}` : '';
      const baseLine = hasRides
        ? `Loaded your last 90 days of training (${w90 ? w90.avgWeeklyHours : audit!.avgWeeklyHours}h/wk avg${habitNote}${
            ab ? `, primary limiter: ${getDimensionLabel(ab.limiter.key, 'en', true)}` : ''
          }).`
        : `Baseline set at FTP ${profile.ftp}W / ${profile.weightKg}kg.`;

      if (mode === 'weekly_free') {
        return {
          role: 'assistant',
          content: `${baseLine} Tell me which days you're free this week, target hours, or focus — I'll build your 7-day plan.`,
        };
      }
      if (mode === 'improvement') {
        return {
          role: 'assistant',
          content: `${baseLine} Choose a limiter and a 4–8 week block, or tell me your weekly constraints for a progressive build.`,
        };
      }
      return {
        role: 'assistant',
        content: hasGpx
          ? `${baseLine} Your GPX course is loaded. Share your target (PR push vs. steady finish) and weekly hours to generate the plan.`
          : `${baseLine} Targeting a segment PR or race? Upload a .GPX route so I can tailor climb pacing, torque work, and a 1:1 course simulation.`,
        recommendGpxUpload: !hasGpx,
      };
    }

    const habitNote = hp ? `，习惯${hp.habitSummary}` : '';
    const baseLine = hasRides
      ? `已读取你近 90 天训练数据（周均 ${w90 ? w90.avgWeeklyHours : audit!.avgWeeklyHours}h${habitNote}${
          ab ? `，第一短板「${ab.limiter.shortLabel}」` : ''
        }）。`
      : `当前按 FTP ${profile.ftp}W / ${profile.weightKg}kg 为基准。`;

    if (mode === 'weekly_free') {
      return {
        role: 'assistant',
        content: `${baseLine}直接告诉我这周哪几天有空、想骑几小时或想练什么，我帮你把这一周安排妥当。`,
      };
    }
    if (mode === 'improvement') {
      return {
        role: 'assistant',
        content: `${baseLine}选择想重点攻克的短板和 4–8 周周期，或告诉我每周时间限制，我为你做渐进式周期突破。`,
      };
    }
    return {
      role: 'assistant',
      content: hasGpx
        ? `${baseLine}已加载你的 GPX 路书，告诉我这场的参赛目标（冲成绩 PB 还是稳健完赛）和每周时间即可排课。`
        : `${baseLine}想刷某段坡 PR 或准备比赛？推荐先上传该赛段或比赛的 .GPX 路书，我能按真实坡度与爬升耗时为你定制专项课与 1:1 模拟。`,
      recommendGpxUpload: !hasGpx,
    };
  };

  const [chatMessages, setChatMessages] = useState<PlanChatMessage[]>(() => [
    buildWelcomeMsg(null, activePlan?.input.goalMode || 'improvement', Boolean(activePlan?.input.gpxProfile)),
  ]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [syncedFromChat, setSyncedFromChat] = useState(false);
  const [hasUnreadCoachAnalysis, setHasUnreadCoachAnalysis] = useState(false);
  const [mobileStudioTab, setMobileStudioTab] = useState<'plan' | 'chat' | 'params'>(() =>
    activePlan ? 'plan' : 'params'
  );
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const analyzedGpxKeyRef = useRef<string | null>(null);

  const [generating, setGenerating] = useState(false);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [selectedWeek, setSelectedWeek] = useState(1);
  const [pendingPushDay, setPendingPushDay] = useState<{
    day: PlanDayItem;
    kind: 'workout' | 'note';
  } | null>(null);
  const [pushing, setPushing] = useState(false);
  const [showApplyDialog, setShowApplyDialog] = useState(false);
  const [pushWeek1ToIcu, setPushWeek1ToIcu] = useState(false);
  const [applyingPlan, setApplyingPlan] = useState(false);
  const [unapplyingPlan, setUnapplyingPlan] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const planPreviewRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const userTouchedScheduleRef = useRef(false);
  const userTouchedLimiterRef = useRef(false);
  const autoGeneratedNonceRef = useRef<number | null>(null);
  const activePlanIdRef = useRef<string | null>(activePlan?.id || null);
  const briefInFlightPlanIdRef = useRef<string | null>(null);
  const pendingGenerateRef = useRef<{
    attemptId: number;
    startedAtMs: number;
    prevPlanId: string | null;
    goalMode: CoachGoalMode;
    raceType: RaceType;
  } | null>(null);
  const recoveringRef = useRef(false);

  useEffect(() => {
    activePlanIdRef.current = activePlan?.id || null;
  }, [activePlan?.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setAuditLoading(true);
    apiClient
      .getTrainingAudit30d()
      .then((res) => {
        if (!active) return;
        setAudit30d(res.audit);
        setChatMessages((prev) =>
          prev.length === 1 && prev[0].role === 'assistant'
            ? [buildWelcomeMsg(res.audit, goalMode, Boolean(gpxProfile))]
            : prev
        );
        const hp = res.audit.habitProfile;
        const baseHours = hp?.typicalWeeklyHours ?? res.audit.window90d?.avgWeeklyHours ?? res.audit.avgWeeklyHours;
        if (!activePlan && !userTouchedScheduleRef.current) {
          if (baseHours >= 3) {
            const suggested = Math.min(22, Math.max(4, Math.round(baseHours * 2) / 2));
            setWeeklyHours(suggested);
          }
          if (hp && hp.inferredAvailableDays.length >= 2) {
            setAvailableDays(hp.inferredAvailableDays);
          }
        }
        if (!activePlan && !coachPreset && !userTouchedLimiterRef.current && res.audit.abilityProfile?.limiter.key) {
          const detectedLim = res.audit.abilityProfile.limiter.key;
          setTargetLimiter(detectedLim);
          const meta = LIMITER_OPTIONS.find((o) => o.key === detectedLim);
          if (meta) {
            setRaceName(
              isEn ? `${meta.shortEn} 4-Week Build` : `${meta.short} 4 周定向突破`
            );
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setAuditLoading(false);
      });
    return () => {
      active = false;
    };
  }, [profile.ftp, profile.weightKg]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh untouched single-message welcome bubble when user switches mode tabs or locale
  useEffect(() => {
    setChatMessages((prev) =>
      prev.length === 1 && prev[0].role === 'assistant'
        ? [buildWelcomeMsg(audit30d, goalMode, Boolean(gpxProfile), locale)]
        : prev
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goalMode, Boolean(gpxProfile), locale]);

  // Re-evaluate uploaded GPX climb durations whenever rider FTP or body weight changes
  useEffect(() => {
    if (!rawGpxXmlRef.current) return;
    try {
      const updated = analyzeGpxRoute(rawGpxXmlRef.current.xml, {
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        fileName: rawGpxXmlRef.current.fileName,
      });
      setGpxProfile(updated);
    } catch {
      // keep previous profile
    }
  }, [profile.ftp, profile.weightKg]);

  // Fetch concrete GPX specialty recommended workouts whenever a GPX route is parsed or loaded
  useEffect(() => {
    if (!gpxProfile) {
      setGpxRecs([]);
      return;
    }
    let active = true;
    setGpxRecsLoading(true);
    apiClient
      .getGpxRecommendations(gpxProfile)
      .then((res) => {
        if (active) setGpxRecs(res.recommendations || []);
      })
      .catch(() => {
        if (active) setGpxRecs([]);
      })
      .finally(() => {
        if (active) setGpxRecsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [gpxProfile]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessages, chatBusy]);

  const switchMode = (nextMode: CoachGoalMode) => {
    if (goalMode !== nextMode) {
      analytics.track('plan_mode_switch', { mode: nextMode });
    }
    setGoalMode(nextMode);
    if (nextMode === 'weekly_free') {
      const meta = WEEKLY_FREE_FOCUSES.find((f) => f.key === weeklyFocus);
      setRaceName(
        isEn
          ? meta?.planNameEn || 'This Week Balanced Training'
          : meta?.planName || '本周综合自由训练'
      );
    } else if (nextMode === 'improvement') {
      const lim = audit30d?.abilityProfile?.limiter.key || targetLimiter;
      const clampedW = durationWeeks >= 4 && durationWeeks <= 8 ? durationWeeks : 6;
      setTargetLimiter(lim);
      setDurationWeeks(clampedW);
      const meta = LIMITER_OPTIONS.find((o) => o.key === lim);
      if (meta) {
        setRaceName(
          isEn
            ? `${meta.shortEn} ${clampedW}-Week Build`
            : `${meta.short} ${clampedW} 周定向突破`
        );
      }
    } else if (nextMode === 'race') {
      if (gpxProfile) {
        setRaceName(gpxProfile.routeName);
      } else if (
        raceName.startsWith('本周') ||
        raceName.includes('定向突破') ||
        raceName.startsWith('This Week') ||
        raceName.includes('-Week Build')
      ) {
        const preset = RACE_PRESETS.find((p) => p.type === raceType) || RACE_PRESETS[0];
        setRaceName(isEn ? preset.nameEn : preset.name);
      }
    }
  };

  const applyPreset = (p: (typeof RACE_PRESETS)[number]) => {
    analytics.track('plan_race_preset_select', { raceType: p.type });
    setGoalMode('race');
    setRaceType(p.type);
    if (!gpxProfile) {
      setRaceName(isEn ? p.nameEn : p.name);
      setDistanceKm(p.distanceKm);
      setElevationM(p.elevationM);
    }
  };

  const selectImprovementLimiter = (
    limKey: HexagonDimensionKey,
    weeks = durationWeeks,
    isUserAction = true
  ) => {
    if (isUserAction) userTouchedLimiterRef.current = true;
    const clamped = weeks >= 4 && weeks <= 8 ? weeks : 4;
    analytics.track('plan_limiter_select', { limiter: limKey, durationWeeks: clamped });
    setGoalMode('improvement');
    setTargetLimiter(limKey);
    setDurationWeeks(clamped);
    const meta = LIMITER_OPTIONS.find((o) => o.key === limKey);
    if (meta) {
      setRaceName(
        isEn ? `${meta.shortEn} ${clamped}-Week Build` : `${meta.short} ${clamped} 周定向突破`
      );
    }
  };

  // Apply external jump preset (Hexagon Radar / FTP Modal / Calendar Empty) — optionally auto-generates 4-wk preview once
  useEffect(() => {
    if (!coachPreset) return;
    if (coachPreset.autoGenerate && auditLoading) return;
    if (autoGeneratedNonceRef.current === coachPreset.nonce) return;

    const resolvedWeeks = coachPreset.durationWeeks || 4;
    const resolvedLimiter =
      coachPreset.limiter || audit30d?.abilityProfile?.limiter.key || targetLimiter || 'threshold';
    const meta = LIMITER_OPTIONS.find((o) => o.key === resolvedLimiter);
    const resolvedName = meta
      ? isEn
        ? `${meta.shortEn} ${resolvedWeeks}-Week Build`
        : `${meta.short} ${resolvedWeeks} 周定向突破`
      : isEn
        ? `Threshold (FTP) ${resolvedWeeks}-Week Build`
        : `FTP 阈值 ${resolvedWeeks} 周定向突破`;

    userTouchedLimiterRef.current = true;
    selectImprovementLimiter(resolvedLimiter, resolvedWeeks, false);

    if (coachPreset.autoGenerate) {
      autoGeneratedNonceRef.current = coachPreset.nonce;
      const hp = audit30d?.habitProfile;
      const baseHours =
        hp?.typicalWeeklyHours ?? audit30d?.window90d?.avgWeeklyHours ?? audit30d?.avgWeeklyHours;
      const resolvedHours =
        !userTouchedScheduleRef.current && baseHours && baseHours >= 3
          ? Math.min(22, Math.max(4, Math.round(baseHours * 2) / 2))
          : weeklyHours;
      const resolvedDays =
        !userTouchedScheduleRef.current && hp && hp.inferredAvailableDays.length >= 2
          ? hp.inferredAvailableDays
          : availableDays;

      setMobileStudioTab('plan');
      void handleGenerate({
        goalMode: 'improvement',
        targetLimiter: resolvedLimiter,
        durationWeeks: resolvedWeeks,
        weeklyHours: resolvedHours,
        availableDays: resolvedDays,
        raceName: resolvedName,
        source: 'preset_auto',
      });
    } else {
      autoGeneratedNonceRef.current = coachPreset.nonce;
      setMobileStudioTab('params');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coachPreset?.nonce, auditLoading]);

  const handleGpxFile = async (file: File | undefined | null) => {
    if (!file) return;
    setGpxError(null);
    if (file.size > 18 * 1024 * 1024) {
      setGpxError(
        pick(
          'GPX 文件超过 18MB，请上传单场赛事或赛段 GPX',
          'GPX file exceeds 18MB. Please upload a single event or segment GPX.'
        )
      );
      return;
    }
    try {
      const xmlText = await file.text();
      const parsed = analyzeGpxRoute(xmlText, {
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        fileName: file.name,
      });
      rawGpxXmlRef.current = { xml: xmlText, fileName: file.name };
      setGoalMode('race');
      setGpxProfile(parsed);
      setShowManualRaceMeta(false);
      setRaceName(parsed.routeName);
      setDistanceKm(Math.max(5, Math.round(parsed.distanceKm)));
      setElevationM(parsed.elevationGainM);
      setRaceType(parsed.recommendedRaceType);
      analytics.track('coach_gpx_analyzed', {
        distanceKm: parsed.distanceKm,
        elevationGainM: parsed.elevationGainM,
        climbCount: parsed.climbs.length,
        recommendedRaceType: parsed.recommendedRaceType,
      });
      setToast({
        type: 'ok',
        text: isEn
          ? `Parsed "${parsed.routeName}" (${parsed.distanceKm} km / ↗${parsed.elevationGainM} m). Analyzing climbs and pacing strategy.`
          : `已解析路书「${parsed.routeName}」（${parsed.distanceKm} km / ↗${parsed.elevationGainM} m），正在解读坡段与备赛策略`,
      });
      const gpxKey = `${parsed.routeName}_${parsed.distanceKm}_${parsed.elevationGainM}`;
      analyzedGpxKeyRef.current = gpxKey;
      void handleSendChat(
        isEn
          ? `Please analyze the uploaded "${parsed.routeName}" GPX course profile alongside my 90-day ability baseline and confirm our race strategy.`
          : `请帮我分析刚上传的「${parsed.routeName}」GPX 路书地形，结合我近 90 天能力评估重点并确认策略`,
        {
          resetHistory: true,
          overrideInput: {
            goalMode: 'race',
            raceName: parsed.routeName,
            raceType: parsed.recommendedRaceType,
            distanceKm: Math.max(5, Math.round(parsed.distanceKm)),
            elevationM: parsed.elevationGainM,
            gpxProfile: parsed,
          },
          markUnreadOnMobile: true,
        }
      );
    } catch (err: any) {
      analytics.track('coach_gpx_error', { reason: analytics.classifyError(err) });
      setGpxError(localizeErrorMsg(err?.message, 'Failed to parse GPX file. Please check the format.', isEn) || 'GPX 解析失败，请检查文件格式');
    }
  };

  const clearGpxProfile = () => {
    analytics.track('coach_gpx_remove');
    rawGpxXmlRef.current = null;
    analyzedGpxKeyRef.current = null;
    setGpxProfile(null);
    setGpxError(null);
  };

  const toggleDay = (list: number[], setter: (v: number[]) => void, day: number) => {
    setter(list.includes(day) ? list.filter((d) => d !== day) : [...list, day].sort((a, b) => a - b));
  };

  const chatStarters = useMemo(() => {
    const limKey = audit30d?.abilityProfile?.limiter.key || 'threshold';
    const limShort = isEn
      ? getDimensionLabel(limKey, 'en', true)
      : audit30d?.abilityProfile?.limiter.shortLabel || 'FTP 阈值';
    if (isEn) {
      if (goalMode === 'weekly_free') {
        return [
          {
            label: 'Tue/Thu evenings + Sunday long ride',
            prompt: 'Plan this week: ≤60 min Tue/Thu evenings and a 2.5h Sunday endurance ride, balanced focus.',
          },
          {
            label: 'Tired week — recovery & Z2',
            prompt: 'Busy and fatigued this week. Keep it to this week only with active recovery and easy Z2 endurance.',
          },
          {
            label: 'Climbing-focused week',
            prompt: 'Plan this week with 2 low-cadence Sweet Spot / Threshold climb sessions plus weekend endurance.',
          },
        ];
      }
      if (goalMode === 'improvement') {
        return [
          {
            label: `6-wk limiter build (${limShort})`,
            prompt: `Build a 6-week plan targeting my primary limiter (${limShort}) based on my 90-day volume, max 60 min on weekdays.`,
          },
          {
            label: '4-wk compact FTP push',
            prompt: 'Build a focused 4-week Threshold (FTP) block for 4 riding days and ~7 hours per week.',
          },
          {
            label: '8-wk aerobic durability',
            prompt: 'Create an 8-week Durability build focused on resisting late-ride power fade.',
          },
        ];
      }
      if (gpxProfile) {
        return [
          {
            label: 'Break down key GPX climbs',
            prompt: `Analyze the climbs on "${gpxProfile.routeName}" against my 90-day profile and flag pacing risks.`,
          },
          {
            label: 'PR-focused build plan',
            prompt: 'I want to push for a PR here. Keep weekdays ≤60 min with longer weekend rides.',
          },
        ];
      }
      return [
        {
          label: 'Local hill climb PR',
          prompt: 'I want to set a PR on a 12 km / 750 m climb in 4 weeks. How should I structure my training?',
        },
        {
          label: '100 km Gran Fondo prep',
          prompt: 'I have a 100 km / 1500 m Gran Fondo in 6 weeks with a hard Saturday group ride.',
        },
      ];
    }
    if (goalMode === 'weekly_free') {
      return [
        {
          label: '排好这周（周二四晚 + 周末长骑）',
          prompt: '帮我安排这一周的课：周二周四晚上各 1 小时以内，周日可以骑 2.5 小时，综合保持状态',
        },
        {
          label: '这周有点累，排一周恢复有氧',
          prompt: '这周工作比较忙身体偏累，只排这一周，以轻松恢复排酸和稳态有氧为主',
        },
        {
          label: '这周想专注练爬坡',
          prompt: '只排这一周课表，想重点练 2 次低踏频爬坡甜区/阈值 + 周末有氧耐力',
        },
      ];
    }
    if (goalMode === 'improvement') {
      return [
        {
          label: `6 周突破第一短板（${limShort}）`,
          prompt: `结合我近 90 天训练量，帮我排一份 6 周「${limShort}」定向提升计划，工作日单次不超过 60 分钟`,
        },
        {
          label: '4 周紧凑拉高 FTP 阈值',
          prompt: '我想用 4 周紧凑提升 FTP 乳酸阈值，每周能骑 4 天约 7 小时',
        },
        {
          label: '8 周长距离有氧抗衰减',
          prompt: '排一份 8 周长期主义有氧抗衰减提升方案，稳步把后程不掉瓦能力练扎实',
        },
      ];
    }
    if (gpxProfile) {
      return [
        {
          label: '解读已上传 GPX 关键坡段',
          prompt: `结合「${gpxProfile.routeName}」GPX 坡段与我近 90 天能力，分析配速风险并给出备赛建议`,
        },
        {
          label: '冲 PB 策略排课',
          prompt: '这场我想冲个人 PB 成绩，工作日单次 ≤60 分钟，周末可长骑，帮我出课程概括',
        },
      ];
    }
    return [
      {
        label: '想刷本地爬坡赛段 PR',
        prompt: '我想在 4 周内刷一段 12km 爬升 750m 的爬坡赛段 PR，该怎么安排训练？',
      },
      {
        label: '备战百公里格兰芬多',
        prompt: '6 周后有一场 100km 爬升 1500m 的格兰芬多比赛，周六固定有车队团练',
      },
    ];
  }, [audit30d, goalMode, gpxProfile, isEn]);

  const handleSendChat = async (
    presetText?: string,
    opts?: {
      resetHistory?: boolean;
      overrideInput?: Partial<RacePlanInput>;
      markUnreadOnMobile?: boolean;
    }
  ) => {
    const text = (presetText ?? chatInput).trim();
    if (!text || chatBusy) return;
    const targetMode = opts?.overrideInput?.goalMode || goalMode;
    const baseHistory = opts?.resetHistory
      ? [buildWelcomeMsg(audit30d, targetMode, Boolean(opts?.overrideInput?.gpxProfile ?? gpxProfile))]
      : chatMessages;
    const nextHistory: PlanChatMessage[] = [...baseHistory, { role: 'user', content: text }];
    const effectiveInput: Partial<RacePlanInput> = {
      goalMode,
      weeklyFocus,
      targetLimiter,
      durationWeeks: goalMode === 'weekly_free' ? 1 : durationWeeks,
      raceName,
      raceDate,
      raceType,
      distanceKm,
      elevationM,
      weeklyHours,
      availableDays,
      strengthDays,
      weekendHardRide,
      coachNotes,
      gpxProfile,
      ...(opts?.overrideInput || {}),
    };
    analytics.track('plan_chat_send', {
      isStarter: Boolean(presetText),
      msgCount: nextHistory.length,
      charLen: text.length,
      goalMode: effectiveInput.goalMode,
      hasGpx: Boolean(effectiveInput.gpxProfile),
    });
    setChatMessages(nextHistory);
    if (!presetText) setChatInput('');
    setChatBusy(true);
    setToast(null);
    try {
      const res = await apiClient.chatForPlan({
        messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        currentInput: effectiveInput,
      });

      if (res.audit) setAudit30d(res.audit);
      const p = res.extractedPatch || {};
      let patched = false;
      if (p.goalMode) {
        setGoalMode(p.goalMode);
        patched = true;
      }
      if (p.weeklyFocus) {
        setWeeklyFocus(p.weeklyFocus);
        patched = true;
      }
      if (p.targetLimiter) {
        setTargetLimiter(p.targetLimiter);
        patched = true;
      }
      if (typeof p.durationWeeks === 'number' && p.durationWeeks >= 4 && p.durationWeeks <= 8) {
        setDurationWeeks(p.durationWeeks);
        patched = true;
      }
      if (p.raceName) {
        setRaceName(p.raceName);
        patched = true;
      }
      if (p.raceDate) {
        setRaceDate(p.raceDate);
        patched = true;
      }
      if (p.raceType) {
        setRaceType(p.raceType);
        patched = true;
      }
      if (typeof p.distanceKm === 'number') {
        setDistanceKm(p.distanceKm);
        patched = true;
      }
      if (typeof p.elevationM === 'number') {
        setElevationM(p.elevationM);
        patched = true;
      }
      if (typeof p.weeklyHours === 'number') {
        setWeeklyHours(p.weeklyHours);
        patched = true;
      }
      if (Array.isArray(p.availableDays) && p.availableDays.length >= 2) {
        setAvailableDays(p.availableDays);
        patched = true;
      }
      if (Array.isArray(p.strengthDays)) {
        setStrengthDays(p.strengthDays);
        patched = true;
      }
      if (typeof p.weekendHardRide === 'boolean') {
        setWeekendHardRide(p.weekendHardRide);
        patched = true;
      }
      if (typeof p.allowBackToBack === 'boolean') {
        setAllowBackToBack(p.allowBackToBack);
        patched = true;
      }
      if (p.stimulusEmphasis) {
        setStimulusEmphasis(p.stimulusEmphasis);
        patched = true;
      }
      if (p.weekdayOverrides !== undefined) {
        setWeekdayOverrides(p.weekdayOverrides);
        patched = true;
      }
      if (p.gpxProfile === null) {
        setGpxProfile(null);
        patched = true;
      }
      if (p.coachNotes) {
        setCoachNotes(p.coachNotes);
        patched = true;
      }
      if (patched) setSyncedFromChat(true);
      if (opts?.markUnreadOnMobile) setHasUnreadCoachAnalysis(true);

      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          patchSummary: res.patchSummary,
          suggestedReplies: res.suggestedReplies,
          stage: res.stage,
          readyToGenerate: res.readyToGenerate,
          recommendGpxUpload: Boolean(res.recommendGpxUpload),
          ...(res.structuredCard ? { structuredCard: res.structuredCard } : {}),
        },
      ]);
    } catch (e: any) {
      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: isEn
            ? `Coach service hit a temporary snag (${localizeErrorMsg(e.message, 'network error', true)}). You can generate directly using the settings panel.`
            : `连接教练服务出现波动（${e.message}），可直接按右侧设置一键生成。`,
        },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  const fetchBriefForPlan = async (planId: string, force = false) => {
    if (!planId) return;
    if (!force && briefInFlightPlanIdRef.current === planId) return;
    briefInFlightPlanIdRef.current = planId;
    setBriefLoading(true);
    setBriefError(null);
    try {
      const res = await apiClient.generatePlanBrief(planId, force);
      if (!mountedRef.current) return;
      if (res.plan && !res.stale && (!activePlanIdRef.current || activePlanIdRef.current === res.plan.id)) {
        onPlanUpdated(res.plan);
      }
    } catch {
      if (mountedRef.current && activePlanIdRef.current === planId) {
        setBriefError(
          pick(
            '教练策略总评暂未加载完成，可稍后重试',
            'Coach strategy summary did not finish loading. Try again shortly.'
          )
        );
      }
    } finally {
      if (briefInFlightPlanIdRef.current === planId) {
        briefInFlightPlanIdRef.current = null;
      }
      if (mountedRef.current) {
        setBriefLoading(false);
      }
    }
  };

  const tryRecoverPendingPlan = async (attemptId?: number): Promise<boolean> => {
    const pending = pendingGenerateRef.current;
    if (!pending) return false;
    if (attemptId !== undefined && pending.attemptId !== attemptId) return false;
    if (recoveringRef.current) return false;
    recoveringRef.current = true;
    try {
      const env = await apiClient.getState();
      const latest = env.authenticated ? env.state?.activePlan : null;
      if (!latest) return false;
      const createdMs = Date.parse(latest.createdAt || '');
      const isFresh =
        latest.id !== pending.prevPlanId ||
        (Number.isFinite(createdMs) && createdMs >= pending.startedAtMs - 5000);
      if (!isFresh) return false;
      if (pendingGenerateRef.current?.attemptId !== pending.attemptId) return false;
      pendingGenerateRef.current = null;
      if (!mountedRef.current) return true;
      activePlanIdRef.current = latest.id;
      analytics.track('plan_generate', {
        goalMode: pending.goalMode,
        raceType: pending.raceType,
        totalWeeks: latest.totalWeeks,
        ok: true,
        recovered: true,
      });
      onPlanUpdated(latest);
      setSelectedWeek(1);
      setMobileStudioTab('plan');
      setGenerating(false);
      setToast({
        type: 'ok',
        text: isEn
          ? `Recovered your ${latest.totalWeeks}-week plan preview · Review and click "Apply to Calendar"`
          : `已恢复刚才生成的 ${latest.totalWeeks} 周计划预览 · 请审阅后点击「应用到训练日历」`,
      });
      if (!latest.aiCoachBrief) {
        void fetchBriefForPlan(latest.id);
      }
      return true;
    } catch {
      return false;
    } finally {
      recoveringRef.current = false;
    }
  };

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && pendingGenerateRef.current) {
        void tryRecoverPendingPlan();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isTransientDisconnectError = (err: unknown): boolean => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const name = String((err as any)?.name || '');
    const msg = String((err as any)?.message || err || '');
    return (
      name === 'AbortError' ||
      name === 'TypeError' ||
      /failed to fetch|load failed|network|abort|timeout|fetch|socket/i.test(msg)
    );
  };

  const handleGenerate = async (overrides?: {
    goalMode?: CoachGoalMode;
    targetLimiter?: HexagonDimensionKey;
    durationWeeks?: number;
    weeklyHours?: number;
    availableDays?: number[];
    raceName?: string;
    source?: 'manual' | 'preset_auto';
  }) => {
    const effGoalMode = overrides?.goalMode ?? goalMode;
    const effTargetLimiter = overrides?.targetLimiter ?? targetLimiter;
    const effDurationWeeks = overrides?.durationWeeks ?? durationWeeks;
    const effWeeklyHours = overrides?.weeklyHours ?? weeklyHours;
    const effAvailableDays = overrides?.availableDays ?? availableDays;
    const effRaceName = overrides?.raceName ?? raceName;
    const attemptId = Date.now() + Math.floor(Math.random() * 1000);
    const pendingMeta = {
      attemptId,
      startedAtMs: Date.now(),
      prevPlanId: activePlan?.id || null,
      goalMode: effGoalMode,
      raceType,
    };
    pendingGenerateRef.current = pendingMeta;
    setGenerating(true);
    setBriefError(null);
    setToast(null);
    try {
      const effectiveRaceDate =
        effGoalMode === 'weekly_free'
          ? defaultFutureDate(6)
          : effGoalMode === 'improvement'
            ? defaultFutureDate(effDurationWeeks * 7 - 1)
            : raceDate;

      const resolvedName =
        effGoalMode === 'weekly_free'
          ? isEn
            ? WEEKLY_FREE_FOCUSES.find((f) => f.key === weeklyFocus)?.planNameEn ||
              'This Week Training Plan'
            : WEEKLY_FREE_FOCUSES.find((f) => f.key === weeklyFocus)?.planName || '本周自由训练安排'
          : effRaceName.trim() ||
            (effGoalMode === 'improvement'
              ? isEn
                ? `${LIMITER_OPTIONS.find((l) => l.key === effTargetLimiter)?.shortEn || 'Performance'} ${effDurationWeeks}-Week Build`
                : `${LIMITER_OPTIONS.find((l) => l.key === effTargetLimiter)?.short || '能力'} ${effDurationWeeks} 周定向突破`
              : isEn
                ? 'Target Race / Segment Plan'
                : '目标赛段 / 赛事计划');

      const input: RacePlanInput = {
        goalMode: effGoalMode,
        weeklyFocus: effGoalMode === 'weekly_free' ? weeklyFocus : undefined,
        targetLimiter:
          effGoalMode === 'improvement' ? effTargetLimiter : audit30d?.abilityProfile?.limiter.key,
        durationWeeks:
          effGoalMode === 'weekly_free'
            ? 1
            : effGoalMode === 'improvement'
              ? effDurationWeeks
              : undefined,
        raceName: resolvedName,
        raceDate: effectiveRaceDate,
        raceType,
        distanceKm: Number(distanceKm) || 50,
        elevationM: Number(elevationM) || 500,
        weeklyHours: Number(effWeeklyHours) || 7.5,
        availableDays: effAvailableDays.length >= 2 ? effAvailableDays : [2, 4, 6, 7],
        strengthDays,
        weekendHardRide,
        allowBackToBack,
        stimulusEmphasis,
        weekdayOverrides,
        weightKg: profile.weightKg,
        ftp: profile.ftp,
        coachNotes: coachNotes.trim() || undefined,
        gpxProfile: effGoalMode === 'race' ? gpxProfile : null,
      };
      // Phase 1: fast deterministic schedule generation (<1s); Phase 2 fetches AI coach brief async
      const res = await apiClient.generatePlan(input, false);
      if (pendingGenerateRef.current?.attemptId !== attemptId) return;
      pendingGenerateRef.current = null;
      activePlanIdRef.current = res.plan.id;
      analytics.track('plan_generate', {
        goalMode: input.goalMode,
        weeklyFocus: input.weeklyFocus,
        targetLimiter: input.targetLimiter,
        hasGpx: Boolean(input.gpxProfile),
        raceType: input.raceType,
        distanceKm: input.distanceKm,
        elevationM: input.elevationM,
        weeklyHours: input.weeklyHours,
        dayCount: input.availableDays.length,
        weekendHardRide: input.weekendHardRide,
        totalWeeks: res.plan.totalWeeks,
        twoPhase: true,
        autoGenerated: overrides?.source === 'preset_auto',
        ok: true,
      });
      onPlanUpdated(res.plan);
      setSelectedWeek(1);
      setMobileStudioTab('plan');
      setGenerating(false);
      setToast({
        type: 'ok',
        text:
          res.plan.totalWeeks === 1
            ? isEn
              ? '7-day plan ready · Review and click "Apply to Calendar" to activate'
              : '已排好本周 7 天课表 · 审阅后点击「应用到训练日历」即可生效'
            : isEn
              ? `${res.plan.totalWeeks}-week plan preview ready · Review and click "Apply to Calendar"`
              : `已生成 ${res.plan.totalWeeks} 周计划预览 · 审阅后点击「应用到训练日历」即可生效`,
      });
      window.setTimeout(() => {
        if (window.innerWidth >= 1024) {
          planPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }, 90);
      if (!res.plan.aiCoachBrief) {
        void fetchBriefForPlan(res.plan.id);
      }
    } catch (e: any) {
      if (pendingGenerateRef.current?.attemptId !== attemptId) return;
      if (isTransientDisconnectError(e)) {
        const recoveredNow = await tryRecoverPendingPlan(attemptId);
        if (recoveredNow) return;
        if (document.visibilityState === 'hidden') {
          // Wait for visibilitychange to visible before recovering or surfacing failure
          return;
        }
        await new Promise((r) => window.setTimeout(r, 700));
        if (pendingGenerateRef.current?.attemptId !== attemptId) return;
        const recoveredRetry = await tryRecoverPendingPlan(attemptId);
        if (recoveredRetry) return;
      }
      pendingGenerateRef.current = null;
      analytics.track('plan_generate', {
        goalMode,
        raceType,
        ok: false,
        reason: analytics.classifyError(e),
      });
      setToast({
        type: 'err',
        text:
          localizeErrorMsg(e?.message, 'Failed to generate plan. Please try again.', isEn) ||
          '生成计划失败，请稍后重试',
      });
      setGenerating(false);
    }
  };

  const handleApplyReplacement = async () => {
    try {
      const res = await apiClient.applyPlanReplacement();
      analytics.track('plan_apply_replacement', { ok: true, icuSynced: Boolean(res.icuSynced) });
      onPlanUpdated(res.plan);
      setToast({
        type: 'ok',
        text: pick(
          `已应用动态调课：目标质量课已替换为轻松有氧恢复${res.icuSynced ? '（已同步 Intervals.icu）' : ''}`,
          `Dynamic adjustment applied: swapped to easy recovery${res.icuSynced ? ' (synced to Intervals.icu)' : ''}`
        ),
      });
    } catch (e: any) {
      analytics.track('plan_apply_replacement', { ok: false });
      setToast({
        type: 'err',
        text: localizeErrorMsg(e?.message, 'Failed to apply adjustment.', isEn),
      });
    }
  };

  const handleUndoReplacement = async () => {
    try {
      const res = await apiClient.undoPlanReplacement();
      analytics.track('calendar_dynamic_adjustment', { action: 'undo', icuSynced: Boolean(res.icuSynced) });
      onPlanUpdated(res.plan);
      setToast({
        type: 'ok',
        text: pick(
          `已恢复原课表「${res.restoredTitle}」${res.icuSynced ? '（已同步 Intervals.icu）' : ''}`,
          `Restored original workout "${res.restoredTitle}"${res.icuSynced ? ' (synced to Intervals.icu)' : ''}`
        ),
      });
    } catch (e: any) {
      if (e?.code === 'pro_required' || e?.status === 403) {
        setShowApplyDialog(false);
        onOpenPro('plan_apply_4wk');
        return;
      }
      setToast({
        type: 'err',
        text: localizeErrorMsg(e?.message, 'Failed to restore original workout.', isEn),
      });
    }
  };

  const undoableReplacementTarget = useMemo(() => {
    if (!activePlan?.days) return null;
    if (activePlan.lastAppliedReplacement?.targetDate) {
      return activePlan.lastAppliedReplacement;
    }
    const dayWithSnap = activePlan.days.find((d) => Boolean(d.preReplacementSnapshot));
    if (!dayWithSnap?.preReplacementSnapshot) return null;
    return {
      targetDate: dayWithSnap.date,
      originalTitle: dayWithSnap.preReplacementSnapshot.title,
      replacedTitle: dayWithSnap.title,
    };
  }, [activePlan]);

  const handleDismissReplacement = async () => {
    try {
      const res = await apiClient.dismissPlanReplacement();
      analytics.track('plan_dismiss_replacement', { ok: true });
      onPlanUpdated(res.plan);
    } catch (e: any) {
      if (e?.code === 'pro_required' || e?.status === 403) {
        setShowApplyDialog(false);
        onOpenPro('plan_apply_4wk');
        return;
      }
      setToast({
        type: 'err',
        text:
          localizeErrorMsg(e?.message, 'Failed to dismiss suggestion.', isEn) || '关闭建议失败',
      });
    }
  };

  const handleConfirmApplyToCalendar = async () => {
    if (!isPro && activePlan && (activePlan.totalWeeks || 1) >= 2) {
      setShowApplyDialog(false);
      analytics.track('pro_gate_intercept', {
        surface: 'race_plan_studio_apply',
        totalWeeks: activePlan.totalWeeks,
      });
      onOpenPro('plan_apply_4wk');
      return;
    }
    setApplyingPlan(true);
    setToast(null);
    try {
      const res = await apiClient.applyPlanToCalendar(Boolean(icuConnected && pushWeek1ToIcu));
      analytics.track('plan_apply_calendar', {
        totalWeeks: res.plan.totalWeeks,
        pushWeek1ToIcu: Boolean(icuConnected && pushWeek1ToIcu),
        icuPushedCount: res.icuPushedCount || 0,
      });
      onPlanUpdated(res.plan);
      setShowApplyDialog(false);
      const displayName = localizePlanName(res.plan, isEn);
      const icuSuffix =
        res.icuPushedCount && res.icuPushedCount > 0
          ? isEn
            ? ` (synced ${res.icuPushedCount} Week 1 workouts to Intervals.icu)`
            : `（并已同步第 1 周 ${res.icuPushedCount} 节课表至 Intervals.icu）`
          : res.icuPushWarning
            ? isEn
              ? ` (ICU note: ${localizeErrorMsg(res.icuPushWarning, 'partial sync warning', true)})`
              : `（ICU 同步提示：${res.icuPushWarning}）`
            : '';
      const msg = isEn
        ? `Applied "${displayName}" to your Training Calendar${icuSuffix}`
        : `已将「${res.plan.input.raceName}」应用到训练日历${icuSuffix}`;
      if (onGoCalendar) {
        onGoCalendar(msg);
      } else {
        setToast({ type: 'ok', text: msg });
      }
    } catch (e: any) {
      if (e?.code === 'pro_required' || e?.status === 403) {
        setShowApplyDialog(false);
        onOpenPro('plan_apply_4wk');
        return;
      }
      setToast({
        type: 'err',
        text:
          localizeErrorMsg(e?.message, 'Failed to apply plan to calendar.', isEn) ||
          '应用到日历失败',
      });
      setShowApplyDialog(false);
    } finally {
      setApplyingPlan(false);
    }
  };

  const handleUnapplyFromCalendar = async () => {
    setUnapplyingPlan(true);
    setToast(null);
    try {
      const res = await apiClient.unapplyPlanFromCalendar();
      const icuRemovedCount = res.icuRemovedCount || 0;
      analytics.track('plan_unapply_calendar', { surface: 'studio', icuRemovedCount });
      onPlanUpdated(res.plan);
      setToast({
        type: 'ok',
        text:
          icuRemovedCount > 0
            ? pick(
                `已从训练日历撤回「${res.plan.input.raceName}」（已同步清理 Intervals.icu 待练课表 ${icuRemovedCount} 节）`,
                `Removed "${res.plan.input.raceName}" from Training Calendar (removed ${icuRemovedCount} planned workout${icuRemovedCount === 1 ? '' : 's'} from Intervals.icu)`
              )
            : pick(
                `已从训练日历撤回「${res.plan.input.raceName}」`,
                `Removed "${res.plan.input.raceName}" from Training Calendar`
              ),
      });
    } catch (e: any) {
      if (e?.code === 'pro_required' || e?.status === 403) {
        setShowApplyDialog(false);
        onOpenPro('plan_apply_4wk');
        return;
      }
      setToast({
        type: 'err',
        text: localizeErrorMsg(e?.message, 'Failed to remove plan.', isEn) || '撤回失败',
      });
    } finally {
      setUnapplyingPlan(false);
    }
  };

  const handleRevisePlan = async (presetFeedback?: string) => {
    const text = (presetFeedback ?? reviseInput).trim();
    if (!text || revisingPlan || !activePlan) return;
    setRevisingPlan(true);
    setToast(null);
    try {
      const res = await apiClient.revisePlanWithAi({
        feedback: text,
        selectedWeek,
      });
      analytics.track('plan_ai_revise', {
        isQuickChip: Boolean(presetFeedback),
        selectedWeek,
        mode: res.mode,
        changeCount: res.changesSummary.length,
        ok: true,
      });
      activePlanIdRef.current = res.plan.id;
      if (res.plan.input) {
        setWeeklyHours(res.plan.input.weeklyHours);
        if (Array.isArray(res.plan.input.availableDays) && res.plan.input.availableDays.length >= 2) {
          setAvailableDays(res.plan.input.availableDays);
        }
        if (Array.isArray(res.plan.input.strengthDays)) {
          setStrengthDays(res.plan.input.strengthDays);
        }
        setWeekendHardRide(Boolean(res.plan.input.weekendHardRide));
        setAllowBackToBack(res.plan.input.allowBackToBack);
        setStimulusEmphasis(res.plan.input.stimulusEmphasis);
        setWeekdayOverrides(res.plan.input.weekdayOverrides);
        setCoachNotes(res.plan.input.coachNotes || '');
      }
      if (selectedWeek > res.plan.totalWeeks) {
        setSelectedWeek(res.plan.totalWeeks);
      }
      onPlanUpdated(res.plan);
      setRevisionBanner({
        reply:
          isEn && hasCjk(res.reply)
            ? `Updated your schedule (${res.changesSummary.length || 1} adjustment${res.changesSummary.length === 1 ? '' : 's'} applied and rebalanced).`
            : res.reply,
        changesSummary:
          isEn && res.changesSummary.some((item) => hasCjk(item))
            ? res.changesSummary.map((item) => (hasCjk(item) ? 'Schedule rebalanced' : item)).slice(0, 1)
            : res.changesSummary,
        weekPlan: res.weekPlan || null,
      });
      if (!presetFeedback) setReviseInput('');
    } catch (e: any) {
      analytics.track('plan_ai_revise', { selectedWeek, ok: false });
      setToast({
        type: 'err',
        text:
          localizeErrorMsg(e?.message, 'Failed to revise plan. Please try again.', isEn) ||
          '修改计划失败，请稍后重试',
      });
    } finally {
      setRevisingPlan(false);
    }
  };

  const handleDayQuickAction = async (date: string, action: PlanDayQuickAction) => {
    if (busyDayDate || !activePlan) return;
    setBusyDayDate(date);
    setToast(null);
    try {
      const res = await apiClient.applyPlanDayAction({ date, action });
      analytics.track('plan_day_quick_action', { date, action, ok: true });
      onPlanUpdated(res.plan);
      const actionSummaryEn: Record<PlanDayQuickAction, string> = {
        swap_alt: `Swapped workout on ${date} for an equivalent alternative.`,
        downgrade_recovery: `Downgraded ${date} to easy Z1/Z2 recovery.`,
        set_rest: `Changed ${date} to a rest day.`,
        add_easy: `Added an easy aerobic ride on ${date}.`,
      };
      const displaySummary =
        isEn && hasCjk(res.summary) ? actionSummaryEn[action] : res.summary;
      setRevisionBanner({
        reply: displaySummary,
        changesSummary: [displaySummary],
      });
    } catch (e: any) {
      analytics.track('plan_day_quick_action', { date, action, ok: false });
      setToast({
        type: 'err',
        text:
          localizeErrorMsg(e?.message, 'Failed to update this day.', isEn) || '单日调课失败',
      });
    } finally {
      setBusyDayDate(null);
    }
  };

  const confirmPushToIcu = async () => {
    if (!pendingPushDay) return;
    setPushing(true);
    setToast(null);
    try {
      if (pendingPushDay.kind === 'workout' && pendingPushDay.day.workout) {
        const res = await apiClient.syncWorkoutToIcu(
          pendingPushDay.day.workout,
          pendingPushDay.day.date,
          true
        );
        analytics.track('plan_workout_sync_icu', {
          kind: 'workout',
          date: pendingPushDay.day.date,
          ok: true,
        });
        setToast({
          type: 'ok',
          text: isEn
            ? `Pushed native %FTP workout to ICU (${pendingPushDay.day.date}) · ${
                res.verification?.allStepsUsePctFtp ? '%FTP verified' : 'Submitted'
              }`
            : `已推送原生 %FTP 课表至 ICU (${pendingPushDay.day.date}) · ${
                res.verification?.allStepsUsePctFtp ? '%FTP 回读通过' : '已提交'
              }`,
        });
      } else if (pendingPushDay.kind === 'note') {
        const res = await apiClient.syncNoteToIcu(pendingPushDay.day.nutrition, true);
        analytics.track('plan_workout_sync_icu', {
          kind: 'note',
          date: pendingPushDay.day.date,
          ok: true,
        });
        setToast({
          type: 'ok',
          text: isEn
            ? `Saved standalone nutrition NOTE (${pendingPushDay.day.date}) · ${
                res.workoutsUnchanged ? 'WORKOUT untouched' : 'Check calendar'
              }`
            : `已写入独立营养 NOTE (${pendingPushDay.day.date}) · ${
                res.workoutsUnchanged ? '当日 WORKOUT 零修改' : '请核对日历'
              }`,
        });
      }
      setPendingPushDay(null);
    } catch (e: any) {
      analytics.track('plan_workout_sync_icu', {
        kind: pendingPushDay.kind,
        date: pendingPushDay.day.date,
        ok: false,
      });
      setToast({
        type: 'err',
        text: localizeErrorMsg(e?.message, 'Failed to sync to Intervals.icu.', isEn),
      });
      setPendingPushDay(null);
    } finally {
      setPushing(false);
    }
  };

  const weeks = useMemo(() => {
    if (!activePlan) return [];
    const map = new Map<number, PlanDayItem[]>();
    for (const d of activePlan.days) {
      if (!map.has(d.weekIndex)) map.set(d.weekIndex, []);
      map.get(d.weekIndex)!.push(d);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [activePlan]);

  const currentWeekDays = weeks.find(([w]) => w === selectedWeek)?.[1] || [];
  const weekLocked = !isPro && selectedWeek > 1;
  const planWorkoutDaysCount = useMemo(
    () => (activePlan ? activePlan.days.filter((d) => d.workout && d.dayType !== 'rest').length : 0),
    [activePlan]
  );
  const planFirstDate = activePlan?.days[0]?.date || '';
  const isPlanApplied = Boolean(activePlan?.appliedToCalendar);
  const isSingleWeekPlan = activePlan?.totalWeeks === 1;

  const w90 = audit30d?.window90d;
  const ab = audit30d?.abilityProfile;
  const hp = audit30d?.habitProfile;
  const has90dRides = Boolean(w90 ? w90.totalRides > 0 : audit30d && audit30d.totalRides > 0);
  const trendBuckets = w90?.monthlyBuckets || audit30d?.weeklyBuckets || [];

  const moreOptionsSummary = useMemo(() => {
    const parts: string[] = [];
    if (strengthDays.length > 0) {
      parts.push(
        isEn
          ? `Strength ${strengthDays.map((d) => WEEKDAY_SHORT_I18N.en[d] || d).join('/')}`
          : `力量 ${strengthDays.map((d) => WEEKDAY_LABELS[d - 1]?.[2]).join('/')}`
      );
    }
    if (weekendHardRide) parts.push(pick('周末团练替换', 'Group ride swap'));
    if (coachNotes.trim()) parts.push(pick('含备忘', 'Notes'));
    return parts.join(' · ');
  }, [strengthDays, weekendHardRide, coachNotes, isEn, pick]);

  const revisionQuickChips = useMemo(() => {
    if (!activePlan) return [];
    if (isEn) {
      if (activePlan.totalWeeks === 1) {
        return [
          'Cap weekday rides at ≤60 min',
          'Dial intensity down for recovery',
          'Make Wednesday a full rest day',
        ];
      }
      return [
        'Cap weekday rides at ≤60 min',
        `Ease Week ${selectedWeek} intensity`,
        'Move long ride to Wednesdays',
        ...(activePlan.input.gpxProfile ? ['Add a 1:1 GPX course simulation'] : []),
      ];
    }
    if (activePlan.totalWeeks === 1) {
      return [
        '周中单次压缩到 60 分钟以内',
        '整体强度降一档，偏恢复排酸',
        '把周三改成完全休息日',
      ];
    }
    return [
      '周中工作日压缩到 60 分钟以内',
      `第 ${selectedWeek} 周强度降一档，偏恢复`,
      '每周三排长骑，联动重排全周',
      ...(activePlan.input.gpxProfile ? ['排入一节 GPX 1:1 全程赛道模拟课'] : []),
    ];
  }, [activePlan, selectedWeek, isEn]);

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Hidden GPX input usable from both Chat and Race/Segment panel */}
      <input
        id={gpxInputId}
        type="file"
        accept=".gpx,application/gpx+xml,text/xml,.xml"
        onChange={(e) => {
          const f = e.target.files?.[0];
          void handleGpxFile(f);
          e.target.value = '';
        }}
        className="sr-only-live"
      />

      {/* Quiet Header + 1-Line 90-Day Baseline Context Strip */}
      <section className="space-y-3">
        {!embedded && (
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h1 className="font-editorial text-xl sm:text-2xl font-bold text-[#18181B]">
              {pick('训练私教', 'Training Coach')}
            </h1>
            {!isPro && (
              <button
                type="button"
                onClick={() => onOpenPro('plan_header')}
                className="btn-surface px-3 py-1.5 rounded-lg text-xs font-medium"
              >
                {isEn ? (
                  <>
                    Week 1 free · <span className="text-[#D94E1F]">Pro unlocks full cycles</span>
                  </>
                ) : (
                  <>
                    第 1 周免费 · <span className="text-[#D94E1F]">Pro 解锁多周周期</span>
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {/* Calm Single-Row 90-Day Baseline Strip (expands only on demand) */}
        <div className="px-4 py-3 rounded-[16px] bg-white text-xs">
          {auditLoading && !audit30d ? (
            <span className="text-[11.5px] text-[#8C9099]">
              {pick('正在读取近 90 天骑行底盘…', 'Loading 90-day training baseline…')}
            </span>
          ) : has90dRides && audit30d ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0 flex-wrap text-[12px] text-[#52525B] num-tabular">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                  <span>
                    {isEn ? (
                      <>
                        90d <strong className="text-[#18181B]">{w90 ? w90.totalRides : audit30d.totalRides}</strong> rides
                      </>
                    ) : (
                      <>
                        近 90 天 <strong className="text-[#18181B]">{w90 ? w90.totalRides : audit30d.totalRides}</strong> 场
                      </>
                    )}
                  </span>
                  <span className="text-[#D4D4D8]">·</span>
                  <span>
                    {isEn ? (
                      <>
                        Avg <strong className="text-[#18181B]">{w90 ? w90.avgWeeklyHours : audit30d.avgWeeklyHours}h</strong>/wk
                      </>
                    ) : (
                      <>
                        周均 <strong className="text-[#18181B]">{w90 ? w90.avgWeeklyHours : audit30d.avgWeeklyHours}h</strong>
                      </>
                    )}
                  </span>
                  {hp && (
                    <>
                      <span className="text-[#D4D4D8]">·</span>
                      <span>
                        {pick('偏好', 'Habit')}{' '}
                        <strong className="text-[#18181B]">
                          {localizeHabitSummary(hp, isEn)}
                        </strong>
                      </span>
                    </>
                  )}
                  {ab && (
                    <>
                      <span className="text-[#D4D4D8] hidden sm:inline">·</span>
                      <span className="hidden sm:inline">
                        {pick('画像', 'Profile')}{' '}
                        <strong className="text-[#18181B]">
                          {translateRiderType(ab.riderType, undefined, locale)}
                        </strong>
                      </span>
                      <span className="text-[#D4D4D8]">·</span>
                      <span>
                        {pick('短板', 'Limiter')}{' '}
                        <strong className="text-[#D94E1F]">
                          {isEn ? getDimensionLabel(ab.limiter.key, 'en', true) : ab.limiter.shortLabel}
                        </strong>
                      </span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('plan_audit_details_toggle', { open: !auditExpanded });
                    setAuditExpanded((v) => !v);
                  }}
                  className="text-[11px] text-[#A1A1AA] hover:text-[#18181B] shrink-0 py-0.5 touch-manipulation"
                >
                  {auditExpanded ? pick('收起 ▴', 'Hide ▴') : pick('详情 ▾', 'Details ▾')}
                </button>
              </div>

              {auditExpanded && (
                <div className="pt-2.5 border-t border-[#F2F2EE] space-y-2 text-[11.5px] text-[#71717A] num-tabular">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span>
                        {pick('状态：', 'Status: ')}
                        {localizeStatusTag(audit30d.statusTag, isEn)}
                      </span>
                      <span>
                        {isEn
                          ? `Avg ${w90 ? w90.avgWeeklyTss : audit30d.avgWeeklyTss} TSS/wk`
                          : `周均 ${w90 ? w90.avgWeeklyTss : audit30d.avgWeeklyTss} TSS`}
                      </span>
                      <span>
                        {isEn
                          ? `Longest ${w90 ? w90.longestRideMin : audit30d.longestRideMin}m`
                          : `最长单次 ${w90 ? w90.longestRideMin : audit30d.longestRideMin}m`}
                      </span>
                      {ab?.estimatedFtp && (
                        <span>
                          {isEn ? `Est. eFTP ${ab.estimatedFtp}W` : `估算 eFTP ${ab.estimatedFtp}W`}
                        </span>
                      )}
                      {ab && (
                        <span>
                          {pick('优势：', 'Strength: ')}
                          {isEn ? getDimensionLabel(ab.strength.key, 'en', true) : ab.strength.shortLabel}
                          {isPro || FREE_VISIBLE_DIM_KEYS.has(ab.strength.key)
                            ? ` (Top ${Math.max(1, Math.round(100 - ab.strength.percentile))}%)`
                            : ''}
                        </span>
                      )}
                    </div>
                    {trendBuckets.length > 0 && (
                      <div className="flex items-center gap-3 shrink-0">
                        {trendBuckets.map((bk) => (
                          <span key={bk.label} className="text-[11px]">
                            {localizeBucketLabel(bk.label, isEn)}{' '}
                            <strong className="text-[#18181B]">{bk.hours}h</strong>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {hp && (
                    <div className="flex items-center gap-2 flex-wrap text-[11px] text-[#52525B] pt-1.5 border-t border-[#F7F7F5]">
                      <span className="text-[#8C9099]">
                        {isEn
                          ? `90d Schedule (${localizeArchetypeLabel(hp.archetype, hp.archetypeLabel, true)}):`
                          : `90天作息画像（${hp.archetypeLabel}）：`}
                      </span>
                      {WEEKDAY_LABELS.map(([wdNum, wdFull]) => {
                        const typMin = hp.perWeekdayTypicalMin[wdNum] || 0;
                        if (typMin <= 0) return null;
                        const isCore = hp.inferredAvailableDays.includes(wdNum);
                        return (
                          <span
                            key={wdNum}
                            className={`px-2 py-0.5 rounded-md ${
                              isCore ? 'bg-[#F7F7F5] text-[#18181B] font-medium' : 'text-[#A1A1AA]'
                            }`}
                          >
                            {isEn ? WEEKDAY_SHORT_I18N.en[wdNum] : wdFull} ~
                            {typMin >= 120 ? `${(typMin / 60).toFixed(1)}h` : `${typMin}m`}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#8C9099]">
              <span>
                {isEn
                  ? `Planning off baseline FTP ${profile.ftp}W. Sync rides to auto-detect your limiters.`
                  : `当前按基准 FTP ${profile.ftp}W 排课，连接码表/平台后可自动识别个人短板`}
              </span>
              <button type="button" onClick={onGoConnect} className="text-[#D94E1F] font-medium shrink-0">
                {pick('去同步 →', 'Connect →')}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Primary 3-Mode Intent Bar: 1) Weekly Free, 2) 4-8w Limiter Improvement, 3) Segment PR / Race */}
      <section className="bg-white rounded-[18px] p-1.5">
        <div className="grid grid-cols-3 gap-1">
          {MODE_OPTIONS.map((item) => {
            const active = goalMode === item.mode;
            return (
              <button
                key={item.mode}
                type="button"
                onClick={() => switchMode(item.mode)}
                className={`min-h-[48px] sm:min-h-[52px] px-2.5 sm:px-4 py-2 rounded-[13px] text-left transition-all touch-manipulation flex flex-col justify-center ${
                  active
                    ? 'bg-[#F5F5F2] text-[#18181B]'
                    : 'text-[#71717A] hover:text-[#18181B] hover:bg-[#FAF9F6]'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      active ? 'bg-[#D94E1F]' : 'bg-transparent'
                    }`}
                  />
                  <span className="text-xs sm:text-[13px] font-semibold truncate">
                    {isEn ? item.titleEn : item.title}
                  </span>
                </div>
                <span className="hidden sm:block text-[11px] text-[#A1A1AA] pl-3 mt-0.5 truncate">
                  {isEn ? item.subtitleEn : item.subtitle}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Mobile View Switcher (Plan vs Setup vs Chat) */}
      <div
        className={`segmented-track grid ${activePlan ? 'grid-cols-3' : 'grid-cols-2'} p-1 rounded-xl gap-1 lg:hidden`}
      >
        {activePlan && (
          <button
            type="button"
            onClick={() => {
              if (mobileStudioTab !== 'plan') analytics.track('plan_mobile_tab_switch', { tab: 'plan' });
              setMobileStudioTab('plan');
            }}
            className={`min-h-[38px] px-2 rounded-[9px] text-xs font-medium flex items-center justify-center gap-1 touch-manipulation ${
              mobileStudioTab === 'plan' ? 'segmented-btn-active' : 'text-[#5E626B]'
            }`}
          >
            <span>{pick('当前课表', 'Plan')}</span>
            {!isPlanApplied && <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            if (mobileStudioTab !== 'params') analytics.track('plan_mobile_tab_switch', { tab: 'params' });
            setMobileStudioTab('params');
          }}
          className={`min-h-[38px] px-2 rounded-[9px] text-xs font-medium flex items-center justify-center gap-1 touch-manipulation ${
            mobileStudioTab === 'params' ? 'segmented-btn-active' : 'text-[#5E626B]'
          }`}
        >
          <span>{pick('排课设置', 'Setup')}</span>
          {syncedFromChat && mobileStudioTab !== 'params' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            if (mobileStudioTab !== 'chat') analytics.track('plan_mobile_tab_switch', { tab: 'chat' });
            setMobileStudioTab('chat');
            setHasUnreadCoachAnalysis(false);
          }}
          className={`min-h-[38px] px-2 rounded-[9px] text-xs font-medium flex items-center justify-center gap-1 touch-manipulation ${
            mobileStudioTab === 'chat' ? 'segmented-btn-active' : 'text-[#5E626B]'
          }`}
        >
          <span>{pick('和教练聊', 'Coach Chat')}</span>
          {hasUnreadCoachAnalysis && mobileStudioTab !== 'chat' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
          )}
        </button>
      </div>

      {toast && (
        <div
          className={`px-4 py-2.5 rounded-2xl text-xs flex items-center justify-between gap-2.5 ${
            toast.type === 'ok' ? 'bg-white text-[#18181B]' : 'bg-[#FEF2F0] text-[#B42318]'
          }`}
        >
          <span className="leading-relaxed">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label={pick('关闭提示', 'Dismiss notification')}
            className="text-[#A1A1AA] hover:text-[#18181B] shrink-0 p-1"
          >
            ✕
          </button>
        </div>
      )}

      {/* Quiet 2-Column Studio: Conversational Coach + Minimal Mode-Specific Controls */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: Calm Conversational Coach */}
        <div
          className={`lg:col-span-7 bg-white rounded-[20px] p-4 sm:p-6 flex-col justify-between gap-3.5 ${
            mobileStudioTab === 'chat' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#F2F2EE]">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold text-[#18181B]">
                {pick('和私教沟通', 'Chat with Coach')}
              </h2>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {(goalMode === 'race' || Boolean(gpxProfile)) && (
                <label
                  htmlFor={gpxInputId}
                  className="inline-flex items-center min-h-[30px] px-2.5 rounded-lg bg-[#F5F5F2] hover:bg-[#EAEAE4] text-[11px] font-medium text-[#18181B] cursor-pointer touch-manipulation"
                >
                  {gpxProfile ? pick('更换 GPX', 'Replace GPX') : pick('+ 传 GPX', '+ GPX')}
                </label>
              )}
              {chatMessages.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('plan_chat_clear', { msgCount: chatMessages.length });
                    analyzedGpxKeyRef.current = null;
                    setChatMessages([buildWelcomeMsg(audit30d, goalMode, Boolean(gpxProfile), locale)]);
                    setSyncedFromChat(false);
                  }}
                  className="min-h-[30px] px-1.5 text-xs text-[#A1A1AA] hover:text-[#18181B] touch-manipulation"
                >
                  {pick('清空', 'Clear')}
                </button>
              )}
            </div>
          </div>

          {/* Messages */}
          <div
            ref={chatScrollRef}
            className="flex-1 min-h-[210px] max-h-[48dvh] sm:max-h-[340px] overflow-y-auto overscroll-contain space-y-3 pr-0.5"
          >
            {chatMessages.map((m, idx) => {
              const isUser = m.role === 'user';
              const isLatestAssistant = !isUser && idx === chatMessages.length - 1;
              const visibleContent = isUser
                ? m.content
                : localizeAssistantFallback(m, { goalMode, weeklyHours, gpxProfile, isEn });
              const visiblePatches =
                !isUser && m.patchSummary && m.patchSummary.length > 0
                  ? isEn && m.patchSummary.some((item) => hasCjk(item))
                    ? ['Parameters updated']
                    : m.patchSummary
                  : [];
              const visibleReplies =
                !isUser && m.suggestedReplies
                  ? isEn
                    ? m.suggestedReplies.filter((opt) => !hasCjk(opt))
                    : m.suggestedReplies
                  : [];
              return (
                <div key={idx} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-2`}>
                  <div
                    className={`max-w-[94%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-line space-y-2.5 ${
                      isUser
                        ? 'bg-[#EAEAE4] text-[#18181B] rounded-br-sm'
                        : 'bg-[#F7F7F5] text-[#3F3F46] rounded-bl-sm'
                    }`}
                  >
                    {!isUser && m.structuredCard?.statusChips && m.structuredCard.statusChips.length > 0 && (
                      <CoachStatusChipsBar chips={m.structuredCard.statusChips} />
                    )}
                    <div>{visibleContent}</div>
                    {!isUser && (m.fuelingPlan || m.structuredCard?.fuelingPlan) && (
                      <FuelingPlanCard
                        todayYmd={defaultFutureDate(0)}
                        plan={(m.fuelingPlan || m.structuredCard?.fuelingPlan)!}
                      />
                    )}
                    {!isUser && (m.rideReview || m.structuredCard?.rideReview) && (
                      <RideReviewCard
                        ride={(m.rideReview || m.structuredCard?.rideReview)!}
                        onAskRecoveryMeal={(prompt) => void handleSendChat(prompt)}
                      />
                    )}
                    {!isUser && m.structuredCard?.options && m.structuredCard.options.length >= 2 && (
                      <CoachChoiceOptionsGrid
                        messageKey={`plan_${idx}`}
                        options={m.structuredCard.options}
                        chosenOptionId={chosenPlanOptByIdx[idx] || null}
                        pendingOptionId={!chosenPlanOptByIdx[idx] ? pendingPlanOptByIdx[idx] || null : null}
                        sending={chatBusy}
                        todayYmd={defaultFutureDate(0)}
                        ftp={profile.ftp}
                        onTogglePending={(optId) =>
                          setPendingPlanOptByIdx((prev) => ({
                            ...prev,
                            [idx]: prev[idx] === optId ? '' : optId,
                          }))
                        }
                        onConfirmOption={(opt) => {
                          setChosenPlanOptByIdx((prev) => ({ ...prev, [idx]: opt.id }));
                          setPendingPlanOptByIdx((prev) => ({ ...prev, [idx]: '' }));
                          void handleSendChat(opt.sendText);
                        }}
                        onPrefillOption={(opt) => {
                          setPendingPlanOptByIdx((prev) => ({ ...prev, [idx]: '' }));
                          setChatInput(opt.sendText);
                        }}
                        onSelectWorkout={onSelectWorkout}
                      />
                    )}
                    {!isUser && m.structuredCard?.bailoutRule && (
                      <CoachBailoutCue text={m.structuredCard.bailoutRule} />
                    )}
                    {!isUser && (m.weekPlan || m.structuredCard?.weekPlan) && (
                      <WeekPlanCard
                        weekPlan={(m.weekPlan || m.structuredCard?.weekPlan)!}
                        todayYmd={defaultFutureDate(0)}
                        onSelectWorkout={onSelectWorkout}
                      />
                    )}
                  </div>

                  {visiblePatches.length > 0 && (
                    <div className="pl-1 text-[11px] text-[#71717A]">
                      {pick('已同步：', 'Synced: ')}
                      {visiblePatches.join(' · ')}
                    </div>
                  )}

                  {/* Proactive GPX upload prompt ONLY when brushing segments / race prepping without GPX */}
                  {isLatestAssistant && m.recommendGpxUpload && !gpxProfile && (
                    <div className="pl-0.5">
                      <label
                        htmlFor={gpxInputId}
                        className="btn-surface inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium text-[#D94E1F] cursor-pointer touch-manipulation"
                      >
                        <span>
                          {pick(
                            '+ 上传赛段 / 比赛 .GPX 丰富上下文',
                            '+ Upload route / race .GPX for pacing analysis'
                          )}
                        </span>
                      </label>
                    </div>
                  )}

                  {isLatestAssistant && visibleReplies.length > 0 && !chatBusy && (
                    <div className="flex flex-col sm:flex-row sm:flex-wrap gap-1.5 pl-0.5 max-w-[96%]">
                      {visibleReplies.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => void handleSendChat(opt)}
                          className="chip-selectable min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs text-left leading-snug touch-manipulation"
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  )}

                  {isLatestAssistant && m.readyToGenerate && (
                    <div className="pl-0.5">
                      <button
                        type="button"
                        disabled={generating}
                        onClick={() => void handleGenerate()}
                        className="btn-surface min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold text-[#D94E1F] disabled:opacity-50 touch-manipulation"
                      >
                        {generating
                          ? pick('正在排课…', 'Building plan…')
                          : goalMode === 'weekly_free'
                            ? pick('按此生成本周课表 →', 'Generate this week →')
                            : pick('确认方向，生成课表 →', 'Confirm & generate plan →')}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {chatBusy && (
              <div className="flex items-start">
                <div className="px-3.5 py-2.5 rounded-2xl rounded-bl-sm bg-[#F7F7F5] text-xs text-[#A1A1AA] flex items-center gap-2">
                  <span className="inline-block w-3.5 h-3.5 border-2 border-[#E5E5E0] border-t-[#18181B] rounded-full animate-spin" />
                  <span>{pick('教练正在思考…', 'Coach is thinking…')}</span>
                </div>
              </div>
            )}
          </div>

          {chatMessages.length === 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              {chatStarters.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  disabled={chatBusy}
                  onClick={() => void handleSendChat(s.prompt)}
                  className="chip-selectable min-h-[34px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs shrink-0 touch-manipulation"
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendChat();
            }}
            className="flex gap-2 pt-2.5 border-t border-[#F2F2EE]"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={
                goalMode === 'weekly_free'
                  ? pick(
                      '如：这周二四六能骑，共 5 小时，想练爬坡…',
                      'e.g. Free Tue/Thu/Sat, ~5h total, climbing focus…'
                    )
                  : goalMode === 'improvement'
                    ? pick(
                        '如：想用 6 周补强阈值，周中最多 1 小时…',
                        'e.g. 6-week Threshold build, max 60m on weekdays…'
                      )
                    : pick(
                        '如：下月去刷妙峰山 PR / 准备百公里比赛…',
                        'e.g. Local hill climb PR next month / 100 km Gran Fondo…'
                      )
              }
              className="field flex-1 min-w-0 h-10 sm:h-9 px-3.5 rounded-[10px] text-[16px] sm:text-xs"
            />
            <button
              type="submit"
              disabled={chatBusy || !chatInput.trim()}
              className="btn-surface h-10 sm:h-9 px-4 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-40 touch-manipulation"
            >
              {pick('发送', 'Send')}
            </button>
          </form>
        </div>

        {/* Right: Minimal Mode-Tailored Setup Sheet (Only 1 Primary CTA!) */}
        <div
          className={`lg:col-span-5 bg-white rounded-[20px] p-4 sm:p-6 flex-col justify-between gap-4 ${
            mobileStudioTab === 'params' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#F2F2EE]">
              <h2 className="text-sm font-semibold text-[#18181B]">
                {goalMode === 'weekly_free'
                  ? pick('本周自由排课', 'This Week Setup')
                  : goalMode === 'improvement'
                    ? pick('短板长期提升 (4–8周)', 'Limiter Build (4–8 Weeks)')
                    : pick('刷赛段 / 赛事备赛', 'Race / Segment Setup')}
              </h2>
              {syncedFromChat && (
                <span className="text-[11px] text-[#D94E1F] font-medium">
                  {pick('已随对话同步', 'Synced from chat')}
                </span>
              )}
            </div>

            {/* MODE 1: Weekly Free (Just arrange THIS week cleanly) */}
            {goalMode === 'weekly_free' && (
              <div className="space-y-3.5">
                <div>
                  <span className="block text-[11px] text-[#A1A1AA] mb-1.5">
                    {pick('本周训练基调', 'Weekly focus')}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {WEEKLY_FREE_FOCUSES.map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => {
                          analytics.track('plan_weekly_focus_select', { focus: f.key });
                          setWeeklyFocus(f.key);
                          setRaceName(isEn ? f.planNameEn : f.planName);
                        }}
                        className={`min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs touch-manipulation ${
                          weeklyFocus === f.key ? 'chip-selected' : 'chip-selectable'
                        }`}
                      >
                        {isEn ? f.labelEn : f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">
                    {pick('本周预计可练总时长 (h)', 'Target weekly hours (h)')}
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={2}
                    max={25}
                    step={0.5}
                    value={weeklyHours}
                    onChange={(e) => {
                      userTouchedScheduleRef.current = true;
                      setWeeklyHours(Number(e.target.value));
                    }}
                    className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                  />
                </div>
              </div>
            )}

            {/* MODE 2: Long-term Limiter Improvement (4–8 Weeks) */}
            {goalMode === 'improvement' && (
              <div className="space-y-3.5">
                <div>
                  <span className="block text-[11px] text-[#A1A1AA] mb-1.5">
                    {pick('选择突破维度', 'Target dimension')}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {LIMITER_OPTIONS.map((opt) => {
                      const isPrimaryLim = ab?.limiter.key === opt.key;
                      const selected = targetLimiter === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => selectImprovementLimiter(opt.key, durationWeeks)}
                          className={`min-h-[38px] sm:min-h-0 px-3 py-2 rounded-[10px] text-xs flex items-center justify-between gap-1 touch-manipulation ${
                            selected ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          <span className="truncate">{isEn ? opt.shortEn : opt.short}</span>
                          {isPrimaryLim && (
                            <span className="text-[10px] font-semibold text-[#D94E1F] shrink-0">
                              {pick('短板', 'Limiter')}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="block text-[11px] text-[#A1A1AA] mb-1">
                      {pick('周期长度', 'Block length')}
                    </span>
                    <div className="grid grid-cols-3 gap-1">
                      {IMPROVEMENT_WEEK_OPTIONS.map((wk) => (
                        <button
                          key={wk}
                          type="button"
                          onClick={() => selectImprovementLimiter(targetLimiter, wk)}
                          className={`h-10 sm:h-9 rounded-[9px] text-xs num-tabular touch-manipulation ${
                            durationWeeks === wk ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          {isEn ? `${wk}w` : `${wk}周`}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">
                      {pick('每周时长 (h)', 'Weekly hours (h)')}
                    </label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={3}
                      max={25}
                      step={0.5}
                      value={weeklyHours}
                      onChange={(e) => {
                        userTouchedScheduleRef.current = true;
                        setWeeklyHours(Number(e.target.value));
                      }}
                      className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* MODE 3: Segment PR / Race Plan (Proactively recommends GPX upload!) */}
            {goalMode === 'race' && (
              <div className="space-y-3.5">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setGpxDragActive(true);
                  }}
                  onDragLeave={() => setGpxDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setGpxDragActive(false);
                    const file = e.dataTransfer.files?.[0];
                    void handleGpxFile(file);
                  }}
                  className={`rounded-2xl p-3.5 transition-colors ${
                    gpxDragActive ? 'bg-[#FFF4F0]' : 'bg-[#F7F7F5]'
                  }`}
                >
                  {!gpxProfile ? (
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                        <span className="text-xs font-semibold text-[#18181B] truncate">
                          {pick('上传赛段 / 比赛 .GPX', 'Upload route / race .GPX')}
                        </span>
                      </div>
                      <label
                        htmlFor={gpxInputId}
                        className="btn-surface min-h-[38px] sm:min-h-0 sm:h-8.5 px-3 rounded-[9px] text-xs font-medium inline-flex items-center shrink-0 cursor-pointer bg-white hover:bg-[#EFEFED] touch-manipulation"
                      >
                        {pick('上传 GPX', 'Upload GPX')}
                      </label>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <strong className="text-xs text-[#18181B] font-semibold block truncate">
                            {gpxProfile.routeName}
                          </strong>
                          <div className="text-[11px] text-[#52525B] num-tabular mt-0.5">
                            {gpxProfile.distanceKm} km · ↗{gpxProfile.elevationGainM} m ·{' '}
                            {pick('预计', 'Est.')}{' '}
                            <strong className="text-[#18181B]">
                              {formatHm(gpxProfile.estimatedFinishMin)}
                            </strong>
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setShowManualRaceMeta((v) => !v)}
                            className="text-[#71717A] hover:text-[#18181B]"
                          >
                            {showManualRaceMeta ? pick('收起', 'Hide') : pick('参数', 'Edit')}
                          </button>
                          <label
                            htmlFor={gpxInputId}
                            className="text-[#71717A] hover:text-[#18181B] cursor-pointer"
                          >
                            {pick('更换', 'Replace')}
                          </label>
                          <button
                            type="button"
                            onClick={clearGpxProfile}
                            className="text-[#A1A1AA] hover:text-[#B42318]"
                          >
                            {pick('移除', 'Remove')}
                          </button>
                        </div>
                      </div>

                      {gpxProfile.hasElevation && (
                        <div className="rounded-xl bg-white px-2.5 pt-2 pb-1">
                          <GpxElevationSvg gpx={gpxProfile} isEn={isEn} />
                        </div>
                      )}

                      {gpxProfile.climbs.length > 0 && (
                        <div className="space-y-1 max-h-24 overflow-y-auto overscroll-contain pr-0.5">
                          {gpxProfile.climbs.slice(0, 3).map((c) => (
                            <div
                              key={c.index}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white text-[11px] num-tabular"
                            >
                              <span className="truncate text-[#18181B]">
                                <strong className="text-[#D94E1F] font-semibold mr-1">
                                  {c.category}
                                </strong>
                                km {c.startKm}–{c.endKm} · {c.lengthKm}km @ {c.avgGradePct}%
                              </span>
                              <span className="text-[#52525B] shrink-0">
                                {isEn ? `~${c.estMinutes}m` : `约 ${c.estMinutes}m`}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {gpxError && <p className="mt-2 text-[11px] text-[#B42318]">{gpxError}</p>}
                </div>

                {/* Hide manual distance/elevation clutter once GPX already filled them (unless toggled) */}
                {(!gpxProfile || showManualRaceMeta) && (
                  <>
                    <div className="grid grid-cols-2 gap-1.5">
                      {RACE_PRESETS.map((p) => (
                        <button
                          key={p.type}
                          type="button"
                          onClick={() => applyPreset(p)}
                          className={`min-h-[34px] sm:min-h-0 px-2.5 py-1.5 rounded-lg text-xs touch-manipulation ${
                            raceType === p.type ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          {isEn ? p.labelEn : p.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="col-span-2">
                        <label className="block text-[11px] text-[#A1A1AA] mb-1">
                          {pick('赛段 / 赛事名称', 'Event / Segment name')}
                        </label>
                        <input
                          type="text"
                          value={raceName}
                          onChange={(e) => setRaceName(e.target.value)}
                          className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#A1A1AA] mb-1">
                          {pick('距离 (km)', 'Distance (km)')}
                        </label>
                        <input
                          type="number"
                          inputMode="numeric"
                          value={distanceKm}
                          onChange={(e) => setDistanceKm(Number(e.target.value))}
                          className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#A1A1AA] mb-1">
                          {pick('爬升 (m)', 'Elevation gain (m)')}
                        </label>
                        <input
                          type="number"
                          inputMode="numeric"
                          value={elevationM}
                          onChange={(e) => setElevationM(Number(e.target.value))}
                          className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                        />
                      </div>
                    </div>
                  </>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">
                      {pick('目标挑战日', 'Target date')}
                    </label>
                    <input
                      type="date"
                      value={raceDate}
                      onChange={(e) => setRaceDate(e.target.value)}
                      className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">
                      {pick('每周时长 (h)', 'Weekly hours (h)')}
                    </label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={3}
                      max={25}
                      step={0.5}
                      value={weeklyHours}
                      onChange={(e) => {
                        userTouchedScheduleRef.current = true;
                        setWeeklyHours(Number(e.target.value));
                      }}
                      className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Shared Essential Control: Available Riding Days + Progressive Disclosure for Advanced Options */}
            <div className="space-y-3 pt-3 border-t border-[#F2F2EE]">
                  <div>
                    <span className="block text-[11px] text-[#A1A1AA] mb-1.5">
                      {pick('可骑日', 'Riding days')}
                    </span>
                    <div className="grid grid-cols-7 gap-1">
                      {WEEKDAY_LABELS.map(([num, , shortLabel, enInitial]) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => {
                            userTouchedScheduleRef.current = true;
                            toggleDay(availableDays, setAvailableDays, num);
                          }}
                          aria-label={isEn ? WEEKDAY_SHORT_I18N.en[num] : WEEKDAY_SHORT_I18N.zh[num]}
                          className={`h-9 rounded-lg text-xs font-medium touch-manipulation ${
                            availableDays.includes(num) ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          {isEn ? enInitial : shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>

              <details className="group rounded-xl bg-[#F7F7F5] px-3 py-2">
                <summary className="list-none flex items-center justify-between gap-2 text-[11.5px] text-[#52525B] cursor-pointer select-none">
                  <span>{pick('更多偏好（力量日 / 团练 / 备忘）', 'More options (strength / group ride / notes)')}</span>
                  <span className="text-[11px] text-[#A1A1AA] truncate max-w-[140px]">
                    {moreOptionsSummary || pick('可选 ▾', 'Optional ▾')}
                  </span>
                </summary>
                <div className="pt-3 mt-2 border-t border-[#EAEAE4] space-y-3">
                  <div>
                    <span className="block text-[11px] text-[#A1A1AA] mb-1">
                      {pick('同周力量日', 'Strength days')}
                    </span>
                    <div className="grid grid-cols-7 gap-1">
                      {WEEKDAY_LABELS.map(([num, , shortLabel, enInitial]) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => toggleDay(strengthDays, setStrengthDays, num)}
                          aria-label={
                            isEn
                              ? `Strength on ${WEEKDAY_SHORT_I18N.en[num]}`
                              : `${WEEKDAY_SHORT_I18N.zh[num]}力量日`
                          }
                          className={`h-8 rounded-lg text-xs touch-manipulation ${
                            strengthDays.includes(num) ? 'chip-selected' : 'chip-selectable bg-white'
                          }`}
                        >
                          {isEn ? enInitial : shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-[11.5px] text-[#52525B] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={weekendHardRide}
                      onChange={(e) => setWeekendHardRide(e.target.checked)}
                      className="w-3.5 h-3.5 rounded accent-[#D94E1F] shrink-0"
                    />
                    <span>
                      {pick(
                        '周末有高强度团练（自动替换周中 1 次质量课）',
                        'Hard weekend group ride (swaps 1 midweek quality session)'
                      )}
                    </span>
                  </label>

                  {goalMode === 'improvement' && (
                    <div>
                      <label className="block text-[11px] text-[#A1A1AA] mb-1">
                        {pick('计划名称', 'Plan name')}
                      </label>
                      <input
                        type="text"
                        value={raceName}
                        onChange={(e) => setRaceName(e.target.value)}
                        className="field bg-white w-full h-9 px-2.5 rounded-lg text-xs"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">
                      {pick('补充限制或偏好', 'Constraints or notes')}
                    </label>
                    <textarea
                      rows={2}
                      value={coachNotes}
                      onChange={(e) => setCoachNotes(e.target.value)}
                      placeholder={pick(
                        '如：工作日单次≤60m、室内台为主、生理期节奏…',
                        'e.g. Weekdays ≤60m, mostly indoor trainer, recovery preference…'
                      )}
                      className="field bg-white w-full px-2.5 py-2 rounded-lg text-[16px] sm:text-xs resize-none"
                    />
                  </div>
                </div>
              </details>
            </div>
          </div>

          <div className="pt-3 border-t border-[#F2F2EE]">
            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerate()}
              className="btn-primary w-full h-11 sm:h-10 rounded-[11px] sm:rounded-[10px] font-medium text-xs disabled:opacity-50 touch-manipulation"
            >
              {generating
                ? pick('正在为你编排课表…', 'Building your plan…')
                : goalMode === 'weekly_free'
                  ? pick('排好这一周课表', 'Build This Week')
                  : goalMode === 'improvement'
                    ? isEn
                      ? `Generate ${durationWeeks}-Week Limiter Build`
                      : `生成 ${durationWeeks} 周短板提升计划`
                    : gpxProfile
                      ? pick('基于 GPX 路书生成备赛计划', 'Build Plan from GPX')
                      : pick('生成赛段 / 备赛计划', 'Build Race / Segment Plan')}
            </button>
          </div>
        </div>
      </section>

      {/* GPX Terrain-Matched Specialty Recommended Courses (ONLY in Race / Segment mode when GPX is uploaded) */}
      {goalMode === 'race' && gpxProfile && (
        <section
          className={`bg-white rounded-[20px] p-4 sm:p-6 space-y-4 ${
            mobileStudioTab === 'chat' ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#F2F2EE]">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-semibold text-[#18181B]">
                {pick('GPX 赛道专项推荐课程', 'GPX Route-Matched Workouts')}
              </h2>
              <span className="text-[11px] text-[#A1A1AA] num-tabular">
                {gpxProfile.routeName} ·{' '}
                {gpxProfile.climbs.length > 0
                  ? isEn
                    ? `${gpxProfile.climbs.length} key climb${gpxProfile.climbs.length > 1 ? 's' : ''}`
                    : `${gpxProfile.climbs.length} 段核心坡`
                  : isEn
                    ? `${gpxProfile.distanceKm} km cruise`
                    : `${gpxProfile.distanceKm} km 巡航`}
              </span>
            </div>
          </div>

          {gpxRecsLoading && gpxRecs.length === 0 ? (
            <div className="skeleton-surface grid grid-cols-1 md:grid-cols-2 gap-4" aria-busy="true">
              <div className="skeleton-block h-40 rounded-2xl" />
              <div className="skeleton-block h-40 rounded-2xl" />
            </div>
          ) : gpxRecs.length > 0 ? (
            <div className="flex md:grid md:grid-cols-2 gap-3.5 md:gap-4 overflow-x-auto md:overflow-visible snap-x snap-mandatory no-scrollbar -mx-1 px-1 pb-1">
              {gpxRecs.map((rec) => {
                const badgeText =
                  isEn && hasCjk(rec.badge)
                    ? rec.isGpxSimulation
                      ? '1:1 Route Sim'
                      : 'Climb Specialty'
                    : rec.badge;
                const workoutTitle =
                  isEn && hasCjk(rec.workout.name)
                    ? rec.isGpxSimulation
                      ? 'GPX 1:1 Course Simulation'
                      : 'GPX Climb-Specific Session'
                    : rec.workout.name;
                const targetClimb =
                  isEn && hasCjk(rec.targetClimbLabel)
                    ? localizeGpxTerrain(rec.targetClimbLabel, true)
                    : rec.targetClimbLabel;
                const reasonText =
                  isEn && hasCjk(rec.reason)
                    ? rec.isGpxSimulation
                      ? 'Pacing rehearsal mirroring the route profile, climb duration, and elevation gain.'
                      : 'Targeted session matched to your route climbs, gradient, and torque demands.'
                    : rec.reason;
                return (
                <div
                  key={rec.id}
                  className="w-[84vw] max-w-[328px] md:w-auto md:max-w-none shrink-0 snap-start rounded-2xl bg-[#F7F7F5] p-4 flex flex-col justify-between space-y-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded-md font-semibold ${
                          rec.isGpxSimulation
                            ? 'bg-[#FFF4F0] text-[#D94E1F]'
                            : 'bg-white text-[#52525B]'
                        }`}
                      >
                        {badgeText}
                      </span>
                      <span className="text-[#71717A] num-tabular">
                        {formatDuration(rec.workout.duration_seconds, locale)} · NP{' '}
                        {Math.round(rec.workout.normalized_power_pct * 100)}%
                      </span>
                    </div>

                    <div>
                      <h3 className="text-[13.5px] font-semibold text-[#18181B] leading-snug">
                        {workoutTitle}
                      </h3>
                      {targetClimb && (
                        <div className="text-[11px] text-[#D94E1F] font-medium mt-0.5 num-tabular">
                          {targetClimb}
                        </div>
                      )}
                    </div>

                    <p className="text-xs text-[#71717A] leading-relaxed">{reasonText}</p>

                    <button
                      type="button"
                      onClick={() => {
                        analytics.track('coach_gpx_workout_open', {
                          workoutId: rec.workout.id,
                          isSimulation: Boolean(rec.isGpxSimulation),
                        });
                        onSelectWorkout?.(rec.workout);
                      }}
                      className="block w-full rounded-xl bg-white px-2.5 py-2 text-left"
                    >
                      <WorkoutBarChart workout={rec.workout} compact height={50} ftp={profile.ftp} />
                    </button>
                  </div>

                  <div className="flex items-center justify-end pt-2 border-t border-[#EAEAE4] text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        analytics.track('coach_gpx_workout_open', {
                          workoutId: rec.workout.id,
                          isSimulation: Boolean(rec.isGpxSimulation),
                        });
                        onSelectWorkout?.(rec.workout);
                      }}
                      className="btn-surface bg-white hover:bg-[#EFEFED] min-h-[36px] sm:min-h-0 sm:h-7.5 px-3 rounded-[8px] font-medium touch-manipulation"
                    >
                      {pick('查看 / 导出', 'View / Export')}
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          ) : null}
        </section>
      )}

      {/* Active / Preview Schedule Display */}
      {activePlan && (
        <div
          ref={planPreviewRef}
          className={`space-y-4 sm:space-y-5 scroll-mt-16 ${
            mobileStudioTab === 'plan' ? 'block' : 'hidden lg:block'
          }`}
        >
          {activePlan.dynamicAdjustmentAlert ? (
            <div className="px-4 sm:px-5 py-3.5 rounded-[16px] bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[13px]">
              <div className="flex items-start sm:items-center gap-2.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 sm:mt-0 shrink-0" />
                <span className="text-[#52525B] leading-relaxed">
                  <strong className="text-[#18181B]">
                    {pick('动态调课建议：', 'Dynamic adjustment: ')}
                  </strong>
                  {localizeDynamicAlert(activePlan.dynamicAdjustmentAlert, isEn)}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDismissReplacement}
                  className="min-h-[38px] sm:min-h-0 sm:h-8.5 px-2.5 rounded-[9px] text-xs font-medium text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors touch-manipulation"
                >
                  {pick('保留原课', 'Keep Original')}
                </button>
                <button
                  type="button"
                  onClick={handleApplyReplacement}
                  className="btn-surface min-h-[38px] sm:min-h-0 sm:h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 touch-manipulation"
                >
                  {pick('应用替换', 'Apply Swap')}
                </button>
              </div>
            </div>
          ) : undoableReplacementTarget ? (
            <div className="px-4 sm:px-5 py-3 rounded-[16px] bg-white flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-1.5 h-1.5 rounded-full bg-[#15803D] shrink-0" />
                <span className="text-[#52525B] truncate num-tabular">
                  {pick(
                    `已调课 ${undoableReplacementTarget.targetDate.slice(5)}：${undoableReplacementTarget.replacedTitle}`,
                    `Adjusted ${undoableReplacementTarget.targetDate.slice(5)}: ${undoableReplacementTarget.replacedTitle}`
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={handleUndoReplacement}
                className="btn-surface h-8 px-3 rounded-[9px] text-xs font-medium text-[#18181B] hover:text-[#D94E1F] shrink-0 touch-manipulation"
              >
                {pick('恢复原课表', 'Restore Original')}
              </button>
            </div>
          ) : null}

          {/* Decluttered Plan Control Header + 1-Line Holistic Revision Bar */}
          <div className="bg-white rounded-[20px] p-4 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-[#F2F2EE]">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-editorial text-lg sm:text-xl font-bold text-[#18181B]">
                    {activePlan.input.goalMode === 'race'
                      ? `${localizePlanName(activePlan, isEn)} · ${activePlan.input.distanceKm} km / ↗${activePlan.input.elevationM} m`
                      : localizePlanName(activePlan, isEn)}
                  </h2>
                  {isPlanApplied ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#15803D]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                      {pick('已排入日历', 'Active on Calendar')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#D94E1F]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
                      {pick('预览待应用', 'Preview Draft')}
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#A1A1AA] num-tabular">
                  {isSingleWeekPlan
                    ? isEn
                      ? `7-day flexible week (${planWorkoutDaysCount} rides) · ${planFirstDate} to ${activePlan.input.raceDate}`
                      : `本周 7 天自由排课（${planWorkoutDaysCount} 节骑行课）· ${planFirstDate} 至 ${activePlan.input.raceDate}`
                    : isEn
                      ? `${activePlan.totalWeeks} weeks (${planWorkoutDaysCount} rides) · ${
                          activePlan.input.goalMode === 'improvement' ? 'Retest' : 'Goal date'
                        } ${activePlan.input.raceDate}${
                          activePlan.input.gpxProfile
                            ? ` · GPX ${activePlan.input.gpxProfile.climbs.length} climb${activePlan.input.gpxProfile.climbs.length === 1 ? '' : 's'}`
                            : ''
                        }`
                      : `共 ${activePlan.totalWeeks} 周（${planWorkoutDaysCount} 节骑行课）· ${
                          activePlan.input.goalMode === 'improvement' ? '复测日' : '目标日'
                        } ${activePlan.input.raceDate}${
                          activePlan.input.gpxProfile
                            ? ` · GPX ${activePlan.input.gpxProfile.climbs.length} 段坡`
                            : ''
                        }`}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                {isPlanApplied ? (
                  <>
                    {onGoCalendar && (
                      <button
                        type="button"
                        onClick={() => onGoCalendar()}
                        className="btn-surface flex-1 sm:flex-none h-10 sm:h-9 px-3.5 rounded-[10px] text-xs font-medium touch-manipulation"
                      >
                        {pick('查看训练日历 →', 'Open Calendar →')}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={unapplyingPlan}
                      onClick={handleUnapplyFromCalendar}
                      className="h-10 sm:h-9 px-3 rounded-[10px] text-xs text-[#71717A] hover:text-[#B42318] disabled:opacity-50 transition-colors touch-manipulation"
                    >
                      {unapplyingPlan ? pick('撤回中…', 'Removing…') : pick('撤回', 'Remove')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('plan_apply_dialog_open', {
                        totalWeeks: activePlan.totalWeeks,
                        goalMode: activePlan.input.goalMode,
                      });
                      setShowApplyDialog(true);
                    }}
                    className="btn-primary w-full sm:w-auto h-11 sm:h-9 px-4 rounded-[11px] sm:rounded-[10px] text-xs font-semibold touch-manipulation"
                  >
                    {pick('应用到训练日历', 'Apply to Calendar')}
                  </button>
                )}
              </div>
            </div>

            {/* Quiet Progressive Disclosure for Multi-Phase Timeline & Coach Strategy (keeps workout cards high above the fold) */}
            {isSingleWeekPlan ? (
              activePlan.aiCoachBrief ? (
                <p className="text-xs text-[#52525B] leading-relaxed">
                  {isEn && hasCjk(activePlan.aiCoachBrief)
                    ? localizePlanBriefFallback(activePlan)
                    : activePlan.aiCoachBrief}
                </p>
              ) : briefLoading ? (
                <div className="flex items-center gap-2 text-xs text-[#71717A]">
                  <span className="inline-block w-3.5 h-3.5 border-2 border-[#E5E5E0] border-t-[#18181B] rounded-full animate-spin shrink-0" />
                  <span>
                    {pick(
                      '本周课表已就绪，正在异步生成教练策略总评…',
                      'Your week is ready. Generating coach strategy notes…'
                    )}
                  </span>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 text-xs text-[#71717A]">
                  <span>
                    {briefError ||
                      pick(
                        '尚未生成教练策略总评，课表可直接审阅与应用',
                        'Coach strategy summary not generated yet. You can still review and apply the plan.'
                      )}
                  </span>
                  <button
                    type="button"
                    onClick={() => void fetchBriefForPlan(activePlan.id, true)}
                    className="text-[#D94E1F] font-medium shrink-0"
                  >
                    {briefError ? pick('重试', 'Retry') : pick('生成总评', 'Generate Notes')}
                  </button>
                </div>
              )
            ) : (
              <details className="group rounded-xl bg-[#F7F7F5] px-3.5 py-2.5">
                <summary className="list-none flex items-center justify-between gap-2 text-xs font-medium text-[#18181B] cursor-pointer select-none">
                  <span>
                    {isEn
                      ? `Periodization (${activePlan.phases
                          .map((p) => localizePhaseTab(p.phase, true))
                          .join(' → ')}) & Coach Strategy`
                      : `阶段规划（${activePlan.phases.map((p) => p.label).join(' → ')}）与教练策略`}
                    {briefLoading && !activePlan.aiCoachBrief && (
                      <span className="ml-1.5 text-[11px] font-normal text-[#A1A1AA]">
                        {pick('· 总评生成中…', '· generating notes…')}
                      </span>
                    )}
                  </span>
                  <span className="text-[11px] text-[#A1A1AA] group-open:hidden shrink-0">
                    {pick('展开 ▾', 'Expand ▾')}
                  </span>
                  <span className="text-[11px] text-[#A1A1AA] hidden group-open:inline shrink-0">
                    {pick('收起 ▴', 'Collapse ▴')}
                  </span>
                </summary>
                <div className="pt-3 mt-2.5 border-t border-[#EAEAE4] space-y-3.5">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {activePlan.phases.map((p, idx) => (
                      <div key={p.phase} className="space-y-1">
                        <div className="text-xs font-semibold text-[#18181B]">
                          0{idx + 1} {localizePhaseLabel(p.phase, p.label, isEn)}{' '}
                          <span className="text-[#A1A1AA] font-normal num-tabular">
                            ({isEn ? `${p.weeks}w` : `${p.weeks}周`})
                          </span>
                        </div>
                        <p className="text-[11px] text-[#71717A] leading-snug">
                          {localizePhaseFocus(p.phase, p.focus, isEn)}
                        </p>
                      </div>
                    ))}
                  </div>
                  {activePlan.aiCoachBrief ? (
                    <p className="text-xs text-[#52525B] leading-relaxed whitespace-pre-line pt-2.5 border-t border-[#EAEAE4]">
                      {isEn && hasCjk(activePlan.aiCoachBrief)
                        ? localizePlanBriefFallback(activePlan)
                        : activePlan.aiCoachBrief}
                    </p>
                  ) : briefLoading ? (
                    <div className="pt-2.5 border-t border-[#EAEAE4] flex items-center gap-2 text-xs text-[#71717A]">
                      <span className="inline-block w-3.5 h-3.5 border-2 border-[#E5E5E0] border-t-[#18181B] rounded-full animate-spin shrink-0" />
                      <span>
                        {pick(
                          '周期课表已就绪，正在结合近 90 天训练量异步生成教练策略总评…',
                          'Schedule ready. Generating coach strategy based on your 90-day volume…'
                        )}
                      </span>
                    </div>
                  ) : (
                    <div className="pt-2.5 border-t border-[#EAEAE4] flex items-center justify-between gap-2 text-xs text-[#71717A]">
                      <span>
                        {briefError ||
                          pick(
                            '尚未生成教练综合策略总评，课表可直接审阅与应用',
                            'Coach strategy summary not generated yet. You can still review and apply the plan.'
                          )}
                      </span>
                      <button
                        type="button"
                        onClick={() => void fetchBriefForPlan(activePlan.id, true)}
                        className="text-[#D94E1F] font-medium shrink-0"
                      >
                        {briefError ? pick('重试', 'Retry') : pick('生成总评', 'Generate Notes')}
                      </button>
                    </div>
                  )}
                </div>
              </details>
            )}

            {/* Compact Holistic Revision Bar (secondary button so Apply-to-Calendar stays the sole primary accent) */}
            <div className="space-y-2.5">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRevisePlan();
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={reviseInput}
                  onChange={(e) => setReviseInput(e.target.value)}
                  placeholder={pick(
                    '如：每周三改长骑 / 周四休息 / 这周降强度…',
                    'e.g. long ride on Wed / rest Thu / easier week…'
                  )}
                  className="field flex-1 min-w-0 h-10 sm:h-9 px-3.5 rounded-[10px] text-[16px] sm:text-xs"
                />
                <button
                  type="submit"
                  disabled={revisingPlan || !reviseInput.trim()}
                  className="btn-surface h-10 sm:h-9 px-3.5 sm:px-4 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-45 touch-manipulation"
                >
                  {revisingPlan ? pick('重排中…', 'Updating…') : pick('联动重排', 'Auto Adjust')}
                </button>
              </form>

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar text-xs">
                {revisionQuickChips.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={revisingPlan}
                    onClick={() => void handleRevisePlan(chip)}
                    className="chip-selectable min-h-[32px] sm:min-h-0 px-2.5 py-1 rounded-lg shrink-0 text-[11.5px] disabled:opacity-50 touch-manipulation"
                  >
                    {chip}
                  </button>
                ))}
              </div>

              {revisionBanner && (
                <div className="p-3.5 rounded-2xl bg-[#F7F7F5] space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[#3F3F46] leading-relaxed">{revisionBanner.reply}</p>
                    <button
                      type="button"
                      onClick={() => setRevisionBanner(null)}
                      aria-label={pick('关闭修改提示', 'Dismiss update summary')}
                      className="text-[#A1A1AA] hover:text-[#18181B] shrink-0 p-1"
                    >
                      ✕
                    </button>
                  </div>
                  {revisionBanner.changesSummary.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {revisionBanner.changesSummary.map((item, i) => (
                        <span
                          key={i}
                          className="px-2.5 py-0.5 rounded-md bg-white text-[#18181B] text-[11px] font-medium num-tabular"
                        >
                          ✓ {item}
                        </span>
                      ))}
                    </div>
                  )}
                  {revisionBanner.weekPlan && (
                    <WeekPlanCard
                      weekPlan={revisionBanner.weekPlan}
                      todayYmd={defaultFutureDate(0)}
                      onSelectWorkout={onSelectWorkout}
                    />
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Week Tabs (omitted for 1-week free schedule; clean localized phase names for multi-week cycles) */}
          {!isSingleWeekPlan && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
              {weeks.map(([weekNum, wDays]) => {
                const phase = wDays[0]?.phase;
                const phaseLabel = localizePhaseTab(phase, isEn);
                const locked = !isPro && weekNum > 1;
                return (
                  <button
                    key={weekNum}
                    type="button"
                    onClick={() => {
                      if (selectedWeek !== weekNum) {
                        analytics.track('plan_week_switch', { week: weekNum, locked });
                      }
                      setSelectedWeek(weekNum);
                    }}
                    className={`min-h-[36px] sm:min-h-0 px-3.5 py-1.5 rounded-lg text-xs shrink-0 num-tabular touch-manipulation ${
                      selectedWeek === weekNum ? 'chip-selected' : 'chip-selectable'
                    }`}
                  >
                    {isEn ? `Week ${weekNum}` : `第 ${weekNum} 周`}
                    {phaseLabel ? ` · ${phaseLabel}` : ''}
                    {locked ? ' · Pro' : ''}
                  </button>
                );
              })}
            </div>
          )}

          {/* Daily Cards with Authentic Colorful Z1-Z7 WorkoutBarChart */}
          {weekLocked ? (
            <div className="bg-white rounded-[20px] p-8 sm:p-10 text-center space-y-3">
              <h3 className="text-base font-semibold text-[#18181B]">
                {isEn
                  ? `Upgrade to Pro to unlock Weeks ${selectedWeek}–${activePlan.totalWeeks}`
                  : `升级 Pro 解锁第 ${selectedWeek}–${activePlan.totalWeeks} 周完整计划`}
              </h3>
              <p className="text-xs text-[#71717A] max-w-md mx-auto leading-relaxed">
                {pick(
                  '「自由排本周」及多周周期第 1 周完全免费；升级 Pro 解锁 4–8 周短板提升与赛事全周期排课。',
                  'Weekly planning and Week 1 of every multi-week block are free. Upgrade to Pro for full 4–8 week limiter builds and event periodization.'
                )}
              </p>
              <button
                type="button"
                onClick={() => onOpenPro('plan_week_lock')}
                className="btn-primary min-h-[42px] sm:min-h-0 px-5 py-2.5 rounded-[10px] font-medium text-xs touch-manipulation"
              >
                {pick('解锁多周完整周期', 'Unlock Full Cycle')}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
              {currentWeekDays.map((day) => (
                <div
                  key={day.date}
                  className="bg-white rounded-[20px] p-4 sm:p-6 flex flex-col justify-between space-y-3.5"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
                      <span className="num-tabular">
                        {day.date.slice(5)} ·{' '}
                        {isEn
                          ? WEEKDAY_SHORT_I18N.en[day.weekday]
                          : WEEKDAY_LABELS[day.weekday - 1]?.[1]}
                      </span>
                      <div className="flex items-center gap-2 num-tabular">
                        {day.workout && (
                          <span className="text-[#71717A]">
                            {formatDuration(day.workout.duration_seconds, locale)} · NP{' '}
                            {Math.round(day.workout.normalized_power_pct * 100)}%
                          </span>
                        )}
                        <span
                          className={
                            day.dayType === 'quality' || day.dayType === 'long'
                              ? 'text-[#D94E1F] font-medium'
                              : ''
                          }
                        >
                          {localizeDayBadge(day.dayType, isEn)}
                        </span>
                      </div>
                    </div>

                    <h4 className="text-sm font-semibold text-[#18181B] tracking-tight">
                      {localizeDayTitle(day, isEn)}
                    </h4>
                    <p className="text-xs text-[#71717A] leading-relaxed">
                      {localizeDayPurpose(day, isEn)}
                    </p>

                    {day.workout && (
                      <button
                        type="button"
                        onClick={() => onSelectWorkout?.(day.workout!, day.date)}
                        className="block w-full pt-1 text-left"
                      >
                        <WorkoutBarChart
                          workout={day.workout}
                          compact
                          height={60}
                          ftp={profile.ftp}
                        />
                      </button>
                    )}

                    {day.workout && (() => {
                      const dFueling = calculateOnBikeFueling({
                        workout: day.workout,
                        ftp: profile.ftp,
                        weightKg: profile.weightKg,
                        gelSpec,
                        locale,
                      });
                      return dFueling.showOnCard ? (
                        <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#F7F7F5] px-2.5 py-1 text-[11px] font-medium text-[#52525B] num-tabular">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                          <span>{dFueling.cardLabel}</span>
                        </div>
                      ) : null;
                    })()}

                    <div className="pt-2.5 border-t border-[#F2F2EE] text-[11px] text-[#A1A1AA] num-tabular flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-medium text-[#52525B]">
                        {localizeNutritionNoteTitle(day.nutrition, isEn)}
                      </span>
                      <span>
                        {isEn
                          ? `Carbs ${day.nutrition.carbLowG}–${day.nutrition.carbHighG}g · Pro ${day.nutrition.proteinLowG}–${day.nutrition.proteinHighG}g · Fat ${day.nutrition.fatLowG}–${day.nutrition.fatHighG}g`
                          : `碳 ${day.nutrition.carbLowG}–${day.nutrition.carbHighG}g · 蛋 ${day.nutrition.proteinLowG}–${day.nutrition.proteinHighG}g · 脂 ${day.nutrition.fatLowG}–${day.nutrition.fatHighG}g`}
                      </span>
                    </div>
                  </div>

                  {/* Clean Minimal Day Footer */}
                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[#F2F2EE] text-xs">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {day.workout && day.stimulusTag !== 'race_day' && (
                        <>
                          <button
                            type="button"
                            disabled={busyDayDate === day.date}
                            onClick={() => void handleDayQuickAction(day.date, 'swap_alt')}
                            className="min-h-[34px] sm:min-h-0 text-[#71717A] hover:text-[#18181B] disabled:opacity-40 transition-colors touch-manipulation"
                          >
                            {busyDayDate === day.date
                              ? pick('调整中…', 'Updating…')
                              : pick('换一节', 'Swap')}
                          </button>
                          {(day.dayType === 'quality' || day.dayType === 'long') && (
                            <button
                              type="button"
                              disabled={busyDayDate === day.date}
                              onClick={() =>
                                void handleDayQuickAction(day.date, 'downgrade_recovery')
                              }
                              className="min-h-[34px] sm:min-h-0 text-[#71717A] hover:text-[#D94E1F] disabled:opacity-40 transition-colors touch-manipulation"
                            >
                              {pick('降阶恢复', 'Easy Swap')}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyDayDate === day.date}
                            onClick={() => void handleDayQuickAction(day.date, 'set_rest')}
                            className="min-h-[34px] sm:min-h-0 text-[#A1A1AA] hover:text-[#B42318] disabled:opacity-40 transition-colors touch-manipulation"
                          >
                            {pick('改休息', 'Set Rest')}
                          </button>
                        </>
                      )}
                      {day.dayType === 'rest' && (
                        <button
                          type="button"
                          disabled={busyDayDate === day.date}
                          onClick={() => void handleDayQuickAction(day.date, 'add_easy')}
                          className="min-h-[34px] sm:min-h-0 text-[#71717A] hover:text-[#D94E1F] disabled:opacity-40 transition-colors touch-manipulation"
                        >
                          {busyDayDate === day.date
                            ? pick('调整中…', 'Updating…')
                            : pick('+ 加练轻松有氧', '+ Add Easy Ride')}
                        </button>
                      )}
                      {icuConnected && (
                        <button
                          type="button"
                          onClick={() => {
                            analytics.track('plan_nutrition_note_open', { date: day.date });
                            setPendingPushDay({ day, kind: 'note' });
                          }}
                          className="min-h-[34px] sm:min-h-0 text-[#A1A1AA] hover:text-[#18181B] touch-manipulation"
                        >
                          {pick('营养 NOTE', 'Nutrition NOTE')}
                        </button>
                      )}
                    </div>

                    {day.workout && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onEditWorkoutInCustomForm(day.workout!)}
                          className="min-h-[34px] sm:min-h-0 px-1 text-[#A1A1AA] hover:text-[#18181B] transition-colors touch-manipulation"
                        >
                          {pick('微调', 'Edit')}
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectWorkout?.(day.workout!, day.date)}
                          className="btn-surface h-8 px-3 rounded-[9px] font-medium touch-manipulation"
                        >
                          {pick('查看 / 导出', 'View / Export')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={showApplyDialog && activePlan !== null}
        title={pick('应用课表到训练日历', 'Apply Plan to Calendar')}
        confirmLabel={pick('确认应用到日历', 'Apply to Calendar')}
        busy={applyingPlan}
        onCancel={() => setShowApplyDialog(false)}
        onConfirm={handleConfirmApplyToCalendar}
      >
        {activePlan && (
          <div className="space-y-3 text-xs">
            <div className="p-3.5 rounded-xl bg-[#F7F7F5] space-y-1 text-[#18181B]">
              <div className="font-semibold">
                {localizePlanName(activePlan, isEn)} ·{' '}
                {activePlan.totalWeeks === 1
                  ? isEn
                    ? `7-day week (${planWorkoutDaysCount} workouts)`
                    : `本周 7 天（${planWorkoutDaysCount} 节骑行课表）`
                  : isEn
                    ? `${activePlan.totalWeeks} weeks (${planWorkoutDaysCount} workouts)`
                    : `共 ${activePlan.totalWeeks} 周（${planWorkoutDaysCount} 节骑行课表）`}
              </div>
              <div className="text-[#71717A] num-tabular">
                {isEn
                  ? `Dates: ${planFirstDate} to ${activePlan.input.raceDate}`
                  : `排期范围：${planFirstDate} 至 ${activePlan.input.raceDate}`}
                {!isPro && activePlan.totalWeeks > 1
                  ? pick(' · 免费开放第 1 周，Pro 解锁全周期', ' · Week 1 free, Pro unlocks full cycle')
                  : ''}
              </div>
            </div>
            <p className="text-[#71717A] leading-relaxed">
              {pick(
                '确认后会将本方案排入「训练日历」并同步每日训练碳水预算；不会覆盖你手动排入或从 Intervals.icu 导入的课表，后续也可随时撤回。',
                'This adds the plan to your Training Calendar and updates daily carb budgets. Manual entries and imported Intervals.icu workouts are never overwritten, and you can remove the plan anytime.'
              )}
            </p>
            {icuConnected && (
              <label className="flex items-start gap-2 pt-1 text-[#18181B] cursor-pointer">
                <input
                  type="checkbox"
                  checked={pushWeek1ToIcu}
                  onChange={(e) => setPushWeek1ToIcu(e.target.checked)}
                  className="mt-0.5 w-3.5 h-3.5 rounded accent-[#D94E1F]"
                />
                <span>
                  {pick(
                    '同时将第 1 周结构化课表（原生 %FTP）同步至 Intervals.icu 日历',
                    'Also sync Week 1 structured workouts (native %FTP) to Intervals.icu'
                  )}
                </span>
              </label>
            )}
          </div>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={pendingPushDay !== null}
        title={
          pendingPushDay?.kind === 'note'
            ? pick('确认写入独立营养 NOTE', 'Confirm Standalone Nutrition NOTE')
            : pick('确认写入原生 %FTP 课表至 ICU', 'Confirm %FTP Workout Sync to ICU')
        }
        confirmLabel={pick('确认写入', 'Sync Now')}
        busy={pushing}
        onCancel={() => setPendingPushDay(null)}
        onConfirm={confirmPushToIcu}
      >
        {pendingPushDay?.kind === 'workout' ? (
          <div className="space-y-2 text-xs">
            <p className="text-[#111214]">
              {pick('日期：', 'Date: ')}
              <strong className="num-tabular">{pendingPushDay.day.date}</strong> ·{' '}
              {pick('课程：', 'Workout: ')}
              <strong>{localizeDayTitle(pendingPushDay.day, isEn)}</strong>
            </p>
            <p>
              {isEn ? (
                <>
                  Uses native{' '}
                  <code className="px-1 py-0.5 rounded bg-[#F1F0EB] text-[#111214]">
                    workout_doc (%ftp)
                  </code>{' '}
                  to sync with Intervals.icu, auto-forwarding to Zwift / Garmin / COROS / Wahoo with post-write verification.
                </>
              ) : (
                <>
                  使用原生{' '}
                  <code className="px-1 py-0.5 rounded bg-[#F1F0EB] text-[#111214]">
                    workout_doc (%ftp)
                  </code>{' '}
                  写入 Intervals.icu，自动下发至 Zwift / Garmin / COROS / Wahoo，并在写后聚焦回读校验。
                </>
              )}
            </p>
          </div>
        ) : pendingPushDay?.kind === 'note' ? (
          <div className="space-y-2 text-xs">
            <p className="font-semibold text-[#111214]">
              {localizeNutritionNoteTitle(pendingPushDay.day.nutrition, isEn)}
            </p>
            <pre className="p-3 rounded-xl bg-[#F7F7F5] text-[11px] text-[#71717A] whitespace-pre-wrap font-sans">
              {localizeNutritionNoteBody(pendingPushDay.day.nutrition, isEn)}
            </pre>
            <p>
              {pick(
                '仅写入独立 NOTE，绝不触碰当日 WORKOUT。',
                "Writes a standalone NOTE only — today's WORKOUT is never modified."
              )}
            </p>
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
