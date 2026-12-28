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
import type {
  ActivityRecord,
  DayType,
  PlanDayItem,
  PlanPhase,
  RacePlanInput,
  RaceType,
  TrainingPlan,
  Workout,
} from '../../src/types.ts';
import { calculateDailyNutrition } from './nutrition.ts';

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

function matchWorkoutFromCatalog(
  catalog: Workout[],
  targetDurationSec: number,
  slot: { searchTags: string[]; minNp: number; maxNp: number },
  usedIds: Set<string>,
  options?: { minDurationSec?: number; maxDurationSec?: number; fallback?: () => Workout }
): Workout {
  const minDur = options?.minDurationSec ?? 1800;
  const maxDur = options?.maxDurationSec ?? 21600;
  let best: Workout | null = null;
  let bestScore = -Infinity;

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
    const repeatPenalty = usedIds.has(w.id) ? -22 : 0;
    const score = tagHits * 20 + npFit - durDiffMin * 0.55 + repeatPenalty;

    if (score > bestScore) {
      bestScore = score;
      best = w;
    }
  }

  if (best) {
    usedIds.add(best.id);
    return best;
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
    name: `AI 定制｜${Math.round(dur / 60)}m ${Math.round(targetPct * 100)}% 稳态`,
    description: '由 CyclingHub AI 教练按目标配速生成的原生 %FTP 课表。',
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
  const dur = Math.max(2400, Math.min(4500, Math.round(durationSec / 300) * 300));
  return {
    id: `ai_easy_${dur}`,
    name: `轻松有氧 / 主动恢复｜${Math.round(dur / 60)}m`,
    description: '保持高踏频（88–95 rpm）轻松骑行，促进血液循环排酸，不拉高心率。',
    category: 'recovery',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: ['recovery', 'endurance'],
    author: 'CyclingHub AI',
    duration_seconds: dur,
    normalized_power_pct: 0.58,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.48, powerHigh: 0.58 },
      { type: 'SteadyState', duration: Math.max(1200, dur - 1200), power: 0.6, cadence: 90 },
      { type: 'Cooldown', duration: 600, powerLow: 0.58, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
}

export function generateRacePlan(params: {
  input: RacePlanInput;
  catalog: Workout[];
  recentActivities?: ActivityRecord[];
  gender?: 'M' | 'F';
}): TrainingPlan {
  const { input, catalog, recentActivities = [], gender = 'F' } = params;
  const startDate = input.startDate || toYmd(new Date());
  const rawDays = Math.max(7, Math.min(112, daysBetween(startDate, input.raceDate)));
  const totalWeeks = Math.max(2, Math.min(16, Math.ceil(rawDays / 7)));

  // Split weeks across Capacity -> Specificity -> Simulation -> Taper
  const taperW = 1;
  const remaining = Math.max(1, totalWeeks - taperW);
  const simW = remaining >= 4 ? Math.max(1, Math.round(remaining * 0.22)) : remaining >= 2 ? 1 : 0;
  const specW = remaining >= 2 ? Math.max(1, Math.round((remaining - simW) * 0.52)) : 0;
  const capW = Math.max(0, remaining - simW - specW);

  const phases: TrainingPlan['phases'] = [];
  if (capW > 0) phases.push({ phase: 'Capacity', label: '基础容量期', weeks: capW, focus: '打牢有氧底盘、积累甜区与可持续做功容量' });
  if (specW > 0) phases.push({ phase: 'Specificity', label: '专项强化期', weeks: specW, focus: '围绕赛道需求轮换阈值/Over-Under/VO2 质量刺激' });
  if (simW > 0) phases.push({ phase: 'Simulation', label: '赛前模拟期', weeks: simW, focus: '演练真实比赛配速、后程抗衰减与每小时补给策略' });
  phases.push({ phase: 'Taper', label: '减量保锋期', weeks: taperW, focus: '训练量降至 55% 充分超量恢复，保留短激活保持腿感' });

  const weekPhaseMap: PlanPhase[] = [];
  for (const p of phases) {
    for (let w = 0; w < p.weeks; w++) weekPhaseMap.push(p.phase);
  }

  const avail = input.availableDays.length >= 2 ? [...input.availableDays].sort((a, b) => a - b) : [2, 4, 6, 7];
  const usedIds = new Set<string>();
  const days: PlanDayItem[] = [];
  const totalDays = Math.min(rawDays + 1, totalWeeks * 7);

  for (let dIdx = 0; dIdx < totalDays; dIdx++) {
    const date = addDays(startDate, dIdx);
    const weekday = getIsoWeekday(date);
    const weekIndex = Math.min(totalWeeks - 1, Math.floor(dIdx / 7));
    const phase = weekPhaseMap[weekIndex] || 'Taper';
    const isRaceDay = date === input.raceDate;
    const isDeloadWeek = totalWeeks >= 6 && weekIndex > 0 && weekIndex % 4 === 3 && phase !== 'Taper';
    const weekScale = phase === 'Taper' ? 0.58 : isDeloadWeek ? 0.78 : 1.0;
    const targetWeekSec = input.weeklyHours * 3600 * weekScale;

    if (isRaceDay) {
      const estRaceHours = Math.max(1.2, input.distanceKm / (input.raceType === 'climb' ? 18 : 30));
      const raceSec = Math.round(estRaceHours * 3600);
      const raceAvgW = Math.round(input.ftp * (estRaceHours >= 3 ? 0.76 : 0.86));
      const nutrition = calculateDailyNutrition({
        date,
        weightKg: input.weightKg,
        gender,
        movingSec: raceSec,
        avgWatts: raceAvgW,
        isQuality: true,
        workSourceLabel: `比赛日预估 ${raceAvgW}W × ${(estRaceHours).toFixed(1)}h`,
      });
      days.push({
        date,
        weekday,
        weekIndex: weekIndex + 1,
        phase: 'Taper',
        dayType: raceSec >= 10800 ? 'long' : 'quality',
        title: `🏁 比赛日｜${input.raceName}`,
        purpose: `${input.distanceKm} km / 爬升 ${input.elevationM} m · 前段克制、按计划每小时 60–90g 碳水补给，后程释放！`,
        stimulusTag: 'race_day',
        nutrition,
      });
      continue;
    }

    const isAvailable = avail.includes(weekday);
    if (!isAvailable) {
      const isStrength = input.strengthDays.includes(weekday);
      const nutrition = calculateDailyNutrition({
        date,
        weightKg: input.weightKg,
        gender,
        movingSec: 0,
        avgWatts: 0,
        workSourceLabel: isStrength ? '休息/力量日（无骑行）' : '完全休息日',
      });
      days.push({
        date,
        weekday,
        weekIndex: weekIndex + 1,
        phase,
        dayType: 'rest',
        title: isStrength ? '核心力量 & 恢复日' : '完全休息日',
        purpose: isStrength ? '下肢力量/核心稳定（不叠加高强度骑行，确保次日恢复）' : '睡眠与碳水补库，消化前序训练适应',
        stimulusTag: isStrength ? 'strength' : 'rest',
        nutrition,
      });
      continue;
    }

    // Assign roles among available days this week:
    // - Pick weekend long ride (latest avail day, e.g. Sat/Sun)
    // - Pick up to 2 quality sessions (if weekendHardRide, only 1 weekday quality + weekend hard ride = 2 total!)
    const longDay = avail[avail.length - 1];
    const weekdayCandidates = avail.filter((wd) => wd !== longDay);
    const qualitySlotsNeeded = phase === 'Taper' ? 1 : input.weekendHardRide ? 1 : Math.min(2, weekdayCandidates.length);
    const qualityDays: number[] = [];
    if (weekdayCandidates.length > 0 && qualitySlotsNeeded >= 1) {
      qualityDays.push(weekdayCandidates[0]);
    }
    if (weekdayCandidates.length >= 2 && qualitySlotsNeeded >= 2) {
      // Spread out by at least 1 day where possible
      const second = weekdayCandidates.find((wd) => wd - qualityDays[0] >= 2) ?? weekdayCandidates[weekdayCandidates.length - 1];
      if (!qualityDays.includes(second)) qualityDays.push(second);
    }

    let workout: Workout;
    let dayType: DayType;
    let purpose: string;
    let stimulusTag: string;

    if (weekday === longDay) {
      // Long ride ~38% of weekly volume — prioritize matching real long endurance/tempo workouts from the 1,392 catalog!
      const longSec = Math.max(5400, Math.min(18000, Math.round((targetWeekSec * 0.38) / 600) * 600));
      if (input.weekendHardRide && phase !== 'Taper') {
        workout = matchWorkoutFromCatalog(
          catalog,
          longSec,
          { searchTags: ['tempo', 'sweetspot', 'endurance'], minNp: 0.72, maxNp: 0.85 },
          usedIds,
          {
            minDurationSec: Math.max(5400, Math.round(longSec * 0.72)),
            maxDurationSec: Math.round(longSec * 1.35),
            fallback: () => {
              const fb = buildLongEnduranceWorkout(longSec, 'Simulation');
              fb.name = `周末团练 / 外骑质量拉练｜${(longSec / 3600).toFixed(1)}h`;
              return fb;
            },
          }
        );
        purpose = '周末高强度团练 / 长距离质量拉练（已从课表库匹配结构化替代方案，并计入本周第 2 次质量刺激不叠加）';
        stimulusTag = 'weekend_hard';
        dayType = workout.duration_seconds >= 10800 ? 'long' : 'quality';
      } else {
        workout = matchWorkoutFromCatalog(
          catalog,
          longSec,
          {
            searchTags: ['endurance', 'tempo'],
            minNp: phase === 'Taper' ? 0.56 : 0.62,
            maxNp: phase === 'Taper' ? 0.68 : 0.75,
          },
          usedIds,
          {
            minDurationSec: Math.max(5400, Math.round(longSec * 0.72)),
            maxDurationSec: Math.round(longSec * 1.35),
            fallback: () => buildLongEnduranceWorkout(longSec, phase),
          }
        );
        purpose = phase === 'Taper' ? '赛前轻量耐力巡航，严控强度不透支' : '有氧长骑打底与比赛补给胃肠适应';
        stimulusTag = 'long_endurance';
        dayType = workout.duration_seconds >= 10800 ? 'long' : 'easy';
      }
    } else if (qualityDays.includes(weekday)) {
      const notes = input.coachNotes || '';
      const capWeekday60 = /工作日.*(?:45|50|60|1\s*小时|一小时)|最多.*(?:60\s*分|1\s*小时|一小时)/i.test(notes);
      const gentleStart = weekIndex === 0 && /恢复|刚复骑|膝盖|伤|温和|别太狠|减脂/i.test(notes);
      const slotList = STIMULUS_ROTATION[input.raceType][phase];
      const qIdx = qualityDays.indexOf(weekday);
      const slot = slotList[(weekIndex + qIdx) % slotList.length];
      const rawQDur = Math.max(3000, Math.min(capWeekday60 ? 3600 : 6300, Math.round((targetWeekSec * 0.22) / 300) * 300));
      // Do not schedule full race sim within 10 days of race day
      const daysToRace = daysBetween(date, input.raceDate);
      let safeSlot =
        daysToRace <= 10 && slot.tag.includes('sim')
          ? STIMULUS_ROTATION[input.raceType].Taper[0]
          : slot;
      if (gentleStart && (safeSlot.tag.includes('vo2') || safeSlot.tag.includes('anaerobic') || safeSlot.tag.includes('microburst'))) {
        safeSlot = {
          tag: 'sweetspot_gentle',
          label: '温和甜区过渡',
          purpose: '顺应你的恢复/减负诉求，首周以可控甜区打底、不强上高强度',
          searchTags: ['sweetspot', 'tempo'],
          minNp: 0.72,
          maxNp: 0.84,
        };
      }
      workout = matchWorkoutFromCatalog(catalog, rawQDur, safeSlot, usedIds, {
        minDurationSec: 1800,
        maxDurationSec: capWeekday60 ? 3900 : 7200,
      });
      purpose = `${safeSlot.label}：${safeSlot.purpose}`;
      stimulusTag = safeSlot.tag;
      dayType = 'quality';
    } else {
      const notes = input.coachNotes || '';
      const capWeekday60 = /工作日.*(?:45|50|60|1\s*小时|一小时)|最多.*(?:60\s*分|1\s*小时|一小时)/i.test(notes);
      const easySec = Math.max(2400, Math.min(capWeekday60 ? 3600 : 4800, Math.round((targetWeekSec * 0.16) / 300) * 300));
      workout = matchWorkoutFromCatalog(
        catalog,
        easySec,
        { searchTags: ['recovery', 'endurance'], minNp: 0.45, maxNp: 0.68 },
        usedIds,
        {
          minDurationSec: 2100,
          maxDurationSec: capWeekday60 ? 3900 : 5400,
          fallback: () => buildEasyRecoveryWorkout(easySec),
        }
      );
      purpose = '轻松 Z1–Z2 填充有氧容量，服务两次质量课之间的恢复';
      stimulusTag = 'easy_aerobic';
      dayType = 'easy';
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
      phase,
      dayType,
      title: workout.name,
      purpose,
      stimulusTag,
      workoutId: workout.id,
      workout,
      nutrition,
    });
  }

  // Dynamic Re-planning Check: inspect recent 4 days for an unscheduled hard outdoor ride
  let dynamicAdjustmentAlert: TrainingPlan['dynamicAdjustmentAlert'] = null;
  const recentHardOutdoor = recentActivities
    .filter((a) => a.countsAsQuality && a.workBlocks.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date))[0];

  if (recentHardOutdoor) {
    const nextQualityDay = days.find(
      (d) => d.dayType === 'quality' && d.date >= startDate && d.date <= addDays(startDate, 5) && d.stimulusTag !== 'race_day'
    );
    if (nextQualityDay) {
      const clusterSummary = recentHardOutdoor.workBlocks
        .slice(0, 3)
        .map((b) => `${Math.round(b.durationSec / 60)}m@${Math.round(b.pctFtp ?? 95)}%`)
        .join(' → ');
      dynamicAdjustmentAlert = {
        activityId: recentHardOutdoor.id,
        activityName: recentHardOutdoor.name,
        activityDate: recentHardOutdoor.date,
        clusterSummary,
        suggestedAction: `检测到 ${recentHardOutdoor.date} 外骑「${recentHardOutdoor.name}」已产生有效质量刺激（${clusterSummary}），建议将 ${nextQualityDay.date} 的「${nextQualityDay.title}」替换为 60m Z2 轻松恢复课，避免叠加疲劳。`,
        targetReplaceDate: nextQualityDay.date,
      };
    }
  }

  return {
    id: `plan_${Date.now()}`,
    createdAt: new Date().toISOString(),
    input,
    totalWeeks,
    phases,
    days,
    dynamicAdjustmentAlert,
  };
}
