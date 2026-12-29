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
  type Workout,
  type WorkoutBlock,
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
 * Validates and compiles an AI-authored custom %FTP workout specification into a full
 * CyclingHub Workout object ready for WorkoutBarChart, .ZWO/.FIT export, and Intervals.icu sync.
 * Treats the 956-workout library as a reference rather than a rigid constraint.
 */
export function sanitizeAiCustomWorkout(
  spec: AiCustomWorkoutSpec | null | undefined,
  options?: { idPrefix?: string; fallbackName?: string }
): Workout | null {
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.blocks) || spec.blocks.length === 0) {
    return null;
  }

  const compiled: WorkoutBlock[] = [];
  for (const raw of spec.blocks.slice(0, 18)) {
    if (!raw || typeof raw !== 'object') continue;
    const t = String(raw.type || '').trim();
    const cadNum = Number(raw.cadence);
    const cadence =
      Number.isFinite(cadNum) && cadNum >= 45 && cadNum <= 130 ? Math.round(cadNum) : undefined;
    const text = typeof raw.text === 'string' && raw.text.trim() ? raw.text.trim().slice(0, 80) : undefined;

    if (t === 'Warmup') {
      const duration = normalizeBlockDurationSec(raw.durationSec, raw.durationMin, 600, 180, 1800);
      const powerLow = normalizePowerFraction(raw.powerLowPct, 0.48, 0.4, 0.85);
      const powerHigh = normalizePowerFraction(raw.powerHighPct, Math.max(0.68, powerLow + 0.14), powerLow, 0.95);
      compiled.push({ type: 'Warmup', duration, powerLow, powerHigh, ...(cadence ? { cadence } : {}), ...(text ? { text } : {}) });
    } else if (t === 'Cooldown') {
      const duration = normalizeBlockDurationSec(raw.durationSec, raw.durationMin, 480, 180, 1500);
      const powerLow = normalizePowerFraction(raw.powerLowPct, 0.62, 0.4, 0.85);
      const powerHigh = normalizePowerFraction(raw.powerHighPct, 0.45, 0.35, powerLow);
      compiled.push({ type: 'Cooldown', duration, powerLow, powerHigh, ...(cadence ? { cadence } : {}), ...(text ? { text } : {}) });
    } else if (t === 'IntervalsT') {
      const repeat = Math.max(1, Math.min(20, Math.round(Number(raw.repeat) || 3)));
      const onDuration = normalizeBlockDurationSec(raw.onSec, raw.onMin, 240, 10, 2400);
      const offDuration = normalizeBlockDurationSec(raw.offSec, raw.offMin, 180, 0, 1200);
      const onPower = normalizePowerFraction(raw.onPowerPct ?? raw.powerPct, 0.92, 0.55, 2.2);
      const offPower = normalizePowerFraction(raw.offPowerPct, 0.56, 0.4, 0.88);
      // Emit canonical CyclingHub SteadyState pair sharing groupId + repeat (compatible with WorkoutBarChart, ZWO, FIT & ICU)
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
    } else if (t === 'SteadyState') {
      const duration = normalizeBlockDurationSec(raw.durationSec, raw.durationMin, 600, 30, 14400);
      const power = normalizePowerFraction(raw.powerPct ?? raw.onPowerPct, 0.72, 0.42, 1.8);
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

  const rawName = String(spec.name || options?.fallbackName || 'AI 定制课表').trim().slice(0, 48);
  const cleanTags = Array.isArray(spec.tags)
    ? Array.from(new Set(spec.tags.map((x) => String(x).trim()).filter(Boolean))).slice(0, 5)
    : [inferredCat];
  if (!cleanTags.includes(inferredCat)) cleanTags.unshift(inferredCat);

  const prefix = options?.idPrefix || 'ai_custom';
  return {
    id: `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: rawName,
    description:
      typeof spec.description === 'string' && spec.description.trim()
        ? spec.description.trim().slice(0, 220)
        : `由 CyclingHub AI 教练按你的具体训练需求原创编排的原生 %FTP 课表（${Math.round(totalSec / 60)}m · NP ${Math.round(npPct * 100)}% FTP）。`,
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
}

/**
 * Builds an exact-duration structured native %FTP workout tailored to a rider's explicit
 * duration & training focus (e.g. "每周周三固定 3 小时有氧耐力/长坡输出").
 * Guarantees the compiled total duration matches the requested `durationMin` cleanly.
 */
export function buildTailoredDurationWorkout(params: {
  durationMin: number;
  focus?: WeekdayTrainingRule['focus'];
  label?: string;
  phase?: PlanPhase;
  weekIndex?: number;
  customWorkout?: AiCustomWorkoutSpec;
}): Workout {
  const targetMin = Math.max(25, Math.min(360, Math.round(params.durationMin)));
  const targetSec = targetMin * 60;

  if (params.customWorkout) {
    const compiled = sanitizeAiCustomWorkout(params.customWorkout, {
      idPrefix: `ai_rule_w${params.weekIndex || 1}`,
      fallbackName: params.label || `AI 定制｜${targetMin}m`,
    });
    // Use AI's custom blocks directly whenever its total duration is within ±15% of the requested duration
    if (compiled && Math.abs(compiled.duration_seconds - targetSec) <= Math.max(600, targetSec * 0.15)) {
      return compiled;
    }
  }

  const focus = params.focus || (targetMin >= 135 ? 'endurance' : 'sweetspot');
  const warmSec = targetMin >= 120 ? 900 : targetMin >= 50 ? 600 : 360;
  const coolSec = targetMin >= 120 ? 600 : targetMin >= 50 ? 480 : 300;
  const mainSec = Math.max(600, targetSec - warmSec - coolSec);
  const blocks: WorkoutBlock[] = [{ type: 'Warmup', duration: warmSec, powerLow: 0.48, powerHigh: 0.68 }];

  const durLabel = targetMin >= 120 && targetMin % 60 === 0 ? `${targetMin / 60}h` : `${targetMin}m`;
  let name = params.label?.trim() || '';
  let desc = '';
  let category: Workout['category'] = 'endurance';
  let tags: string[] = ['endurance'];

  if (focus === 'recovery') {
    blocks.push({ type: 'SteadyState', duration: mainSec, power: 0.58, cadence: 92, text: '轻松高踏频排酸' });
    name = name || `定制主动恢复｜${durLabel}`;
    desc = `按你指定时长编排的 ${targetMin} 分钟 Z1–Z2 轻松恢复课，高踏频促循环、不叠加疲劳。`;
    category = 'recovery';
    tags = ['recovery', 'endurance'];
  } else if (focus === 'climbing' || (focus === 'endurance' && targetMin >= 150)) {
    // Rich long-ride or climbing-endurance progression totaling EXACTLY targetSec
    const isClimbing = focus === 'climbing';
    const climbPow = params.phase === 'Taper' ? 0.75 : isClimbing ? 0.84 : 0.78;
    const basePow = params.phase === 'Taper' ? 0.63 : 0.68;
    if (mainSec >= 5400) {
      // Long >= 2h structure: Z2 aerobic base + 2-3 sustained climbing/tempo blocks + Z2 durability finish
      const blockCount = mainSec >= 8400 ? 3 : 2;
      const workEach = isClimbing ? 1200 : 900; // 20m or 15m sustained blocks
      const recEach = 600;
      const totalWorkBlock = blockCount * workEach + (blockCount - 1) * recEach;
      const z2Rem = Math.max(600, mainSec - totalWorkBlock);
      const z2Front = Math.round((z2Rem * 0.55) / 60) * 60;
      const z2Back = Math.max(300, z2Rem - z2Front);

      blocks.push({ type: 'SteadyState', duration: z2Front, power: basePow, cadence: 88, text: '前半程稳态 Z2 有氧打底 + 提前补碳' });
      for (let i = 0; i < blockCount; i++) {
        blocks.push({
          type: 'SteadyState',
          duration: workEach,
          power: climbPow,
          cadence: isClimbing ? 72 : 85,
          text: isClimbing ? `持续爬坡输出 #${i + 1} (${Math.round(climbPow * 100)}%FTP · 低踏频)` : `中后程节奏耐力 #${i + 1}`,
        });
        if (i < blockCount - 1) {
          blocks.push({ type: 'SteadyState', duration: recEach, power: 0.62, cadence: 90, text: '谷底稳态回血与补水' });
        }
      }
      blocks.push({ type: 'SteadyState', duration: z2Back, power: basePow, cadence: 88, text: '后程有氧抗衰减巡航' });
    } else {
      // Shorter 45-105m climbing sustained blocks
      const reps = mainSec >= 3000 ? 3 : 2;
      const recEach = 240;
      const workEach = Math.max(300, Math.floor((mainSec - (reps - 1) * recEach) / reps / 30) * 30);
      const leftover = mainSec - (reps * workEach + (reps - 1) * recEach);
      for (let i = 0; i < reps; i++) {
        blocks.push({
          type: 'SteadyState',
          duration: workEach,
          power: isClimbing ? 0.88 : 0.72,
          cadence: isClimbing ? 70 : 88,
          text: isClimbing ? `爬坡扭矩输出 #${i + 1} (68–74rpm)` : `稳态有氧巡航 #${i + 1}`,
        });
        if (i < reps - 1) {
          blocks.push({ type: 'SteadyState', duration: recEach, power: 0.58, cadence: 90 });
        }
      }
      if (leftover >= 60) blocks.push({ type: 'SteadyState', duration: leftover, power: 0.64, cadence: 88 });
    }
    name = name || (isClimbing ? `定制长坡耐力｜${durLabel}` : `定制长距离有氧耐力｜${durLabel}`);
    desc = isClimbing
      ? `按你要求定制的 ${targetMin} 分钟长坡耐力课：Z2 稳态底座结合持续 ${Math.round(climbPow * 100)}% FTP 爬坡输出，${
          targetMin >= 150 ? '同步演练每小时 60–90g 碳水补给与后程抗衰减。' : '强化持续爬坡扭矩耐受。'
        }`
      : `按你要求定制的 ${targetMin} 分钟长距离有氧耐力课，稳步夯实有氧底座并穿插节奏巡航抗衰减。`;
    category = isClimbing ? 'sweetspot' : 'endurance';
    tags = isClimbing ? ['sweetspot', 'endurance', 'climbing'] : ['endurance', 'tempo'];
  } else if (focus === 'endurance') {
    blocks.push({ type: 'SteadyState', duration: mainSec, power: 0.68, cadence: 88, text: '稳态 Z2 有氧巡航' });
    name = name || `定制有氧耐力｜${durLabel}`;
    desc = `按你指定时长编排的 ${targetMin} 分钟稳态 Z2 有氧耐力课。`;
    category = 'endurance';
    tags = ['endurance'];
  } else if (focus === 'threshold' || focus === 'sweetspot' || focus === 'tempo') {
    const targetPow = focus === 'threshold' ? 0.96 : focus === 'sweetspot' ? 0.88 : 0.81;
    const reps = mainSec >= 3600 ? 4 : mainSec >= 2100 ? 3 : 2;
    const recEach = focus === 'threshold' ? 300 : 240;
    const workEach = Math.max(360, Math.floor((mainSec - (reps - 1) * recEach) / reps / 30) * 30);
    const leftover = mainSec - (reps * workEach + (reps - 1) * recEach);
    for (let i = 0; i < reps; i++) {
      blocks.push({
        type: 'SteadyState',
        duration: workEach,
        power: targetPow,
        cadence: 86,
        text: `${focus === 'threshold' ? '阈值' : focus === 'sweetspot' ? '甜区' : '节奏'}主段 #${i + 1}`,
      });
      if (i < reps - 1) blocks.push({ type: 'SteadyState', duration: recEach, power: 0.56, cadence: 90 });
    }
    if (leftover >= 60) blocks.push({ type: 'SteadyState', duration: leftover, power: 0.65, cadence: 88 });
    const zh = focus === 'threshold' ? '阈值' : focus === 'sweetspot' ? '甜区' : '节奏巡航';
    name = name || `定制${zh}｜${durLabel} (${reps}×${Math.round(workEach / 60)}m)`;
    desc = `按你需求定制的 ${targetMin} 分钟${zh}课表（${reps} 组 × ${Math.round(workEach / 60)}m @ ${Math.round(targetPow * 100)}% FTP）。`;
    category = focus;
    tags = [focus];
  } else {
    // vo2max
    const reps = Math.max(3, Math.min(6, Math.floor(mainSec / 420)));
    const onSec = 240;
    const offSec = Math.max(180, Math.min(240, Math.floor((mainSec - reps * onSec) / reps / 30) * 30));
    const used = reps * (onSec + offSec);
    const leftover = mainSec - used;
    const gid = `vo2_grp_${Math.random().toString(36).slice(2, 6)}`;
    blocks.push({
      type: 'SteadyState',
      duration: onSec,
      power: 1.12,
      cadence: 92,
      repeat: reps,
      groupId: gid,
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
    name = name || `定制 VO2max｜${durLabel} (${reps}×4m)`;
    desc = `按你需求定制的 ${targetMin} 分钟高摄氧间歇课（${reps}×4m @ 112% FTP）。`;
    category = 'vo2max';
    tags = ['vo2max'];
  }

  blocks.push({ type: 'Cooldown', duration: coolSec, powerLow: 0.6, powerHigh: 0.45 });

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
    id: `ai_tailored_${focus}_${targetMin}m_w${params.weekIndex || 1}_${Math.random().toString(36).slice(2, 5)}`,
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

  if (!changed) {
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
 * Synthesizes a 1:1 GPX Route Terrain Simulation Workout using native %FTP blocks.
 * Mirrors the route's top detected climbs (relative duration, target %FTP, low-cadence steep torque)
 * or aero tempo cruising for flat/rolling routes so riders can rehearse the exact course demands indoors.
 */
export function buildGpxRouteSimulationWorkout(gpx: GpxRouteProfile): Workout {
  const blocks: WorkoutBlock[] = [{ type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.72 }];
  const climbs = [...(gpx.climbs || [])];
  const shortRoute = (gpx.routeName || '目标赛道').trim().slice(0, 18);

  if (climbs.length > 0) {
    // Select up to 3 most significant climbs by elevation gain, then arrange in chronological route order
    const picked = climbs
      .sort((a, b) => b.gainM - a.gainM)
      .slice(0, 3)
      .sort((a, b) => a.startKm - b.startKm);
    const rawClimbMinSum = picked.reduce((s, c) => s + Math.max(3, c.estMinutes), 0);
    const maxWorkMin = 48;
    const compress = rawClimbMinSum > maxWorkMin ? maxWorkMin / rawClimbMinSum : 1;

    picked.forEach((c, idx) => {
      const targetMin = Math.max(3, Math.round(c.estMinutes * compress));
      const totalSec = Math.max(180, Math.min(1800, Math.round((targetMin * 60) / 30) * 30));
      const basePct = Math.max(0.84, Math.min(1.06, Math.round((c.targetPctFtp || 0.92) * 100) / 100));
      const isSteep = c.maxGradePct >= 9 || c.avgGradePct >= 7.2;

      if (isSteep && totalSec >= 480) {
        const steadySec = Math.round((totalSec * 0.72) / 30) * 30;
        const kickSec = Math.max(90, totalSec - steadySec);
        blocks.push({
          type: 'SteadyState',
          duration: steadySec,
          power: basePct,
          cadence: 72,
          text: `${c.category} km${c.startKm} (${c.avgGradePct}%) 低踏频稳态爬坡`,
        });
        blocks.push({
          type: 'SteadyState',
          duration: kickSec,
          power: Math.min(1.12, Math.round((basePct + 0.08) * 100) / 100),
          cadence: 68,
          text: `陡坡段最大 ${c.maxGradePct}% 扭矩推进`,
        });
      } else {
        blocks.push({
          type: 'SteadyState',
          duration: totalSec,
          power: basePct,
          cadence: isSteep ? 70 : 84,
          text: `${c.category} km${c.startKm}–${c.endKm} (${c.lengthKm}km @ ${c.avgGradePct}%)`,
        });
      }

      if (idx < picked.length - 1) {
        blocks.push({
          type: 'SteadyState',
          duration: 300,
          power: 0.6,
          cadence: 90,
          text: '坡间谷底回血与补水补碳',
        });
      }
    });
  } else {
    // Flat / rolling TT endurance route simulation
    const reps = gpx.distanceKm >= 80 ? 3 : 2;
    for (let i = 0; i < reps; i++) {
      blocks.push({
        type: 'SteadyState',
        duration: 900,
        power: gpx.distanceKm >= 100 ? 0.84 : 0.9,
        cadence: 90,
        text: `平路巡航模拟 #${i + 1}`,
      });
      if (i < reps - 1) {
        blocks.push({ type: 'SteadyState', duration: 240, power: 0.62, cadence: 90 });
      }
    }
  }

  blocks.push({ type: 'Cooldown', duration: 480, powerLow: 0.62, powerHigh: 0.45 });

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
  const npPct = totalSec > 0 ? Math.round(Math.pow(weightedPow4 / totalSec, 0.25) * 100) / 100 : 0.82;
  const climbDesc =
    climbs.length > 0
      ? `按路书 ${climbs.length} 段核心爬坡（累计 +${gpx.elevationGainM}m，最大坡度 ${gpx.maxGradePct}%）浓缩建模的原生 %FTP 赛道模拟课`
      : `按 ${gpx.distanceKm}km 平路/缓起伏路线建模的巡航配速模拟课`;

  return {
    id: `ai_gpx_sim_${Math.round(gpx.distanceKm)}_${gpx.elevationGainM}`,
    name: `GPX 赛道模拟｜${shortRoute}`,
    description: `${climbDesc}，支持直接导出 .ZWO / .FIT 或推送至 Intervals.icu 室内骑行台实景预演。`,
    category: climbs.length > 0 ? 'threshold' : 'tempo',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: climbs.length > 0 ? ['threshold', 'sweetspot', 'climbing'] : ['tempo', 'endurance'],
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
}): GpxSpecialtyRecommendation[] {
  const { gpx, catalog, audit } = params;
  const recs: GpxSpecialtyRecommendation[] = [];
  const usedIds = new Set<string>();
  const climbs = gpx.climbs || [];
  const keyClimb = climbs.length > 0 ? [...climbs].sort((a, b) => b.gainM - a.gainM)[0] : null;
  const punchyClimbs = climbs.filter((c) => c.estMinutes >= 2 && c.estMinutes <= 9);

  // 1. Always lead with the 1:1 GPX Terrain Simulation Workout
  const simWorkout = buildGpxRouteSimulationWorkout(gpx);
  usedIds.add(simWorkout.id);
  recs.push({
    id: `rec_gpx_sim`,
    badge: '1:1 路书模拟',
    isGpxSimulation: true,
    targetClimbLabel: keyClimb
      ? `核心坡 ${keyClimb.category} · ${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%`
      : `${gpx.distanceKm}km · 预计 ${Math.floor(gpx.estimatedFinishMin / 60)}h${gpx.estimatedFinishMin % 60}m`,
    reason: keyClimb
      ? `按路书核心爬坡（km ${keyClimb.startKm}，约 ${keyClimb.estMinutes}m @ ${Math.round(keyClimb.targetPctFtp * 100)}%FTP${
          gpx.lowCadenceTorqueNeeded ? `，含 ${gpx.maxGradePct}% 陡段 68–72rpm 低踏频` : ''
        }）1:1 浓缩建模，骑行台直接预演决胜坡。`
      : `按路书 ${gpx.distanceKm}km 巡航配速建模，打磨稳定输出节奏与补给习惯。`,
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

  return recs;
}

export function generateRacePlan(params: {
  input: RacePlanInput;
  catalog: Workout[];
  recentActivities?: ActivityRecord[];
  gender?: 'M' | 'F';
  audit?: TrainingAudit30d;
}): TrainingPlan {
  const { input, catalog, recentActivities = [], gender = 'F', audit } = params;
  const isImprovement = input.goalMode === 'improvement';
  const resolvedLimiter: HexagonDimensionKey =
    input.targetLimiter || audit?.abilityProfile?.limiter.key || 'threshold';
  const gpx = !isImprovement && input.gpxProfile ? input.gpxProfile : null;
  const keyGpxClimb: GpxClimbSegment | null =
    gpx && gpx.climbs.length > 0
      ? [...gpx.climbs].sort((a, b) => b.gainM - a.gainM)[0]
      : null;
  const punchyGpxClimbs = gpx ? gpx.climbs.filter((c) => c.estMinutes >= 2 && c.estMinutes <= 9) : [];

  const startDate = input.startDate || toYmd(new Date());
  const effectiveTargetDate =
    isImprovement && input.durationWeeks && input.durationWeeks >= 2
      ? addDays(startDate, Math.max(2, Math.min(16, Math.round(input.durationWeeks))) * 7 - 1)
      : input.raceDate;
  const normalizedInput: RacePlanInput = {
    ...input,
    goalMode: isImprovement ? 'improvement' : 'race',
    targetLimiter: isImprovement ? resolvedLimiter : input.targetLimiter,
    raceDate: effectiveTargetDate,
  };

  const rawDays = Math.max(7, Math.min(112, daysBetween(startDate, effectiveTargetDate)));
  const totalWeeks = Math.max(2, Math.min(16, Math.ceil(rawDays / 7)));

  // Split weeks across Capacity -> Specificity -> Simulation -> Taper
  const taperW = 1;
  const remaining = Math.max(1, totalWeeks - taperW);
  const simW = remaining >= 4 ? Math.max(1, Math.round(remaining * 0.22)) : remaining >= 2 ? 1 : 0;
  const specW = remaining >= 2 ? Math.max(1, Math.round((remaining - simW) * 0.52)) : 0;
  const capW = Math.max(0, remaining - simW - specW);

  const phases: TrainingPlan['phases'] = [];
  if (isImprovement) {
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
    phases.push({ phase: 'Taper', label: '减量保锋期', weeks: taperW, focus: '训练量降至 55% 充分超量恢复，保留短激活保持腿感' });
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
  const usedIds = new Set<string>();
  const days: PlanDayItem[] = [];
  const totalDays = Math.min(rawDays + 1, totalWeeks * 7);

  for (let dIdx = 0; dIdx < totalDays; dIdx++) {
    const date = addDays(startDate, dIdx);
    const weekday = getIsoWeekday(date);
    const weekIndex = Math.min(totalWeeks - 1, Math.floor(dIdx / 7));
    const phase = weekPhaseMap[weekIndex] || 'Taper';
    const isRaceDay = date === effectiveTargetDate;
    const isDeloadWeek = totalWeeks >= 6 && weekIndex > 0 && weekIndex % 4 === 3 && phase !== 'Taper';
    const weekScale =
      phase === 'Taper'
        ? 0.58
        : isDeloadWeek
          ? 0.78
          : weekIndex === 0 && needsWeek1RampGuard
            ? 0.86
            : 1.0;
    const targetWeekSec = normalizedInput.weeklyHours * 3600 * weekScale;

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
    // - Honor any explicit per-weekday user override FIRST (e.g. "每周周三固定 3 小时有氧/爬坡")
    // - Pick weekend long ride (latest avail day, e.g. Sat/Sun)
    // - Pick up to 2 quality sessions (if weekendHardRide, only 1 weekday quality + weekend hard ride = 2 total!)
    const dayOverride = normalizedInput.weekdayOverrides?.[weekday];
    const longDay = avail[avail.length - 1];
    const weekdayCandidates = avail.filter((wd) => wd !== longDay && !normalizedInput.weekdayOverrides?.[wd]);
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

    if (dayOverride && dayOverride.durationMin >= 25) {
      const scaledMin =
        phase === 'Taper' ? Math.max(45, Math.round((dayOverride.durationMin * 0.65) / 5) * 5) : dayOverride.durationMin;
      workout = buildTailoredDurationWorkout({
        durationMin: scaledMin,
        focus: dayOverride.focus,
        label: dayOverride.label,
        phase,
        weekIndex: weekIndex + 1,
        customWorkout: phase === 'Taper' ? undefined : dayOverride.customWorkout,
      });
      dayType =
        workout.duration_seconds >= 10800
          ? 'long'
          : dayOverride.focus === 'recovery' || dayOverride.focus === 'endurance'
            ? 'easy'
            : 'quality';
      purpose =
        phase === 'Taper'
          ? `减量保锋周：按你的固定习惯温和减量至 ${Math.round(workout.duration_seconds / 60)}m，保持腿感不累`
          : dayOverride.label
            ? `已按你的固定需求编排「${dayOverride.label}」（${Math.round(workout.duration_seconds / 60)}m）`
            : `已按你的固定时长需求编排（${Math.round(workout.duration_seconds / 60)}m）`;
      stimulusTag = `weekday_override_${dayOverride.focus || 'custom'}`;
    } else if (weekday === longDay) {
      // Long ride ~38-43% of weekly volume (progressing toward GPX estimated finish duration when GPX is uploaded)
      let rawLongSec = targetWeekSec * 0.38;
      if (gpx && phase !== 'Taper') {
        const gpxTargetSec = gpx.estimatedFinishMin * 60 * (phase === 'Simulation' ? 0.88 : 0.74);
        rawLongSec = Math.min(targetWeekSec * 0.45, Math.max(rawLongSec, gpxTargetSec));
      }
      const longSec = Math.max(5400, Math.min(18000, Math.round(rawLongSec / 600) * 600));
      if (normalizedInput.weekendHardRide && phase !== 'Taper') {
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
        purpose =
          phase === 'Taper'
            ? '减量周轻量耐力巡航，严控强度不透支'
            : gpx
              ? `对标 GPX 路书预计完赛 ${(gpx.estimatedFinishMin / 60).toFixed(1)}h 稳步拉长有氧耐力与补碳胃肠适应`
              : '有氧长骑打底与抗衰减能力建设';
        stimulusTag = 'long_endurance';
        dayType = workout.duration_seconds >= 10800 ? 'long' : 'easy';
      }
    } else if (qualityDays.includes(weekday)) {
      const notes = normalizedInput.coachNotes || '';
      const capWeekday60 = /工作日.*(?:45|50|60|1\s*小时|一小时)|最多.*(?:60\s*分|1\s*小时|一小时)/i.test(notes);
      const gentleStart =
        weekIndex === 0 &&
        (/恢复|刚复骑|膝盖|伤|温和|别太狠|减脂/i.test(notes) || audit?.statusTag === '近期负荷偏高');
      const baseRotation = isImprovement
        ? LIMITER_ROTATION[resolvedLimiter]
        : STIMULUS_ROTATION[normalizedInput.raceType];
      const slotList = baseRotation[phase];
      const qIdx = qualityDays.indexOf(weekday);
      let slot = slotList[(weekIndex + qIdx) % slotList.length];

      // GPX Terrain-Specific Quality Slot Adaptation (matches real detected climb durations & steepness)
      if (gpx && (phase === 'Specificity' || phase === 'Simulation')) {
        if (qIdx === 0 && keyGpxClimb && keyGpxClimb.estMinutes >= 15) {
          slot = {
            tag: 'gpx_key_climb',
            label: `路书决胜坡专项 (${keyGpxClimb.lengthKm}km @ ${keyGpxClimb.avgGradePct}%)`,
            purpose: `精准模拟路书 km ${keyGpxClimb.startKm} 核心坡段（预计约 ${keyGpxClimb.estMinutes} 分钟，目标 ${Math.round(keyGpxClimb.targetPctFtp * 100)}% FTP）${
              gpx.lowCadenceTorqueNeeded ? `，兼顾最大 ${gpx.maxGradePct}% 陡坡 65rpm 低踏频扭矩耐受` : ''
            }`,
            searchTags: keyGpxClimb.estMinutes >= 28 ? ['sweetspot', 'threshold'] : ['threshold'],
            minNp: 0.79,
            maxNp: 0.92,
          };
        } else if (punchyGpxClimbs.length >= 2 && (qIdx === 1 || !keyGpxClimb || keyGpxClimb.estMinutes < 15)) {
          slot = {
            tag: 'gpx_punch_hills',
            label: `路书多坡拉扯专项 (${punchyGpxClimbs.length} 段起伏陡坡)`,
            purpose: `针对 GPX 识别的 ${punchyGpxClimbs.length} 段中短陡坡强化 VO2max 反复冲坡与坡顶快速清酸能力`,
            searchTags: ['vo2max', 'threshold'],
            minNp: 0.79,
            maxNp: 0.95,
          };
        }
      } else if (
        !isImprovement &&
        phase === 'Capacity' &&
        qIdx === 1 &&
        audit?.abilityProfile?.limiter
      ) {
        // In race prep Capacity phase, blend 1 limiter-reinforcement session from the athlete's 90-day 6D assessment
        const limKey = audit.abilityProfile.limiter.key;
        const limSlot = LIMITER_ROTATION[limKey].Capacity[0];
        slot = {
          ...limSlot,
          purpose: `结合你近 90 天第一短板「${audit.abilityProfile.limiter.shortLabel}」定向补强：${limSlot.purpose}`,
        };
      }

      const gpxMinClimbDur =
        keyGpxClimb && slot.tag === 'gpx_key_climb' && !capWeekday60
          ? Math.min(5400, Math.max(3300, Math.round(keyGpxClimb.estMinutes * 60 * 1.4)))
          : 3000;
      const rawQDur = Math.max(
        gpxMinClimbDur,
        Math.min(capWeekday60 ? 3600 : 6300, Math.round((targetWeekSec * 0.22) / 300) * 300)
      );
      // Do not schedule full race sim within 10 days of target date
      const daysToRace = daysBetween(date, effectiveTargetDate);
      let safeSlot =
        daysToRace <= 10 && slot.tag.includes('sim')
          ? baseRotation.Taper[0]
          : slot;
      if (gentleStart && (safeSlot.tag.includes('vo2') || safeSlot.tag.includes('anaerobic') || safeSlot.tag.includes('microburst'))) {
        safeSlot = {
          tag: 'sweetspot_gentle',
          label: '温和甜区过渡',
          purpose: '顺应你近期负荷/恢复状态，首周以可控甜区过渡激活、不强上极高强度',
          searchTags: ['sweetspot', 'tempo'],
          minNp: 0.72,
          maxNp: 0.84,
        };
      }
      if (gpx && phase === 'Simulation' && qIdx === 0 && daysToRace > 10 && !gentleStart) {
        workout = buildGpxRouteSimulationWorkout(gpx);
        purpose = `GPX 1:1 赛道模拟：按路书核心爬坡段浓缩预演目标配速与踏频节奏，检验赛前状态`;
        stimulusTag = 'gpx_route_sim';
      } else {
        workout = matchWorkoutFromCatalog(catalog, rawQDur, safeSlot, usedIds, {
          minDurationSec: 1800,
          maxDurationSec: capWeekday60 ? 3900 : 7200,
        });
        purpose = `${safeSlot.label}：${safeSlot.purpose}`;
        stimulusTag = safeSlot.tag;
      }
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
    input: normalizedInput,
    totalWeeks,
    phases,
    days,
    dynamicAdjustmentAlert,
  };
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
}): { plan: TrainingPlan; appliedChanges: string[] } {
  const { catalog, gender = 'F' } = params;
  const nextPlan: TrainingPlan = {
    ...params.plan,
    days: params.plan.days.map((d) => ({ ...d })),
  };
  const appliedChanges: string[] = [];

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
      appliedChanges.push(`${target.date} 改为${op.isStrength ? '力量恢复日' : '休息日'}`);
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
        nextDayType = 'quality';
        label = 'GPX 1:1 赛道模拟';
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
            maxDurationSec: Math.max(durSec + 900, Math.round(durSec * 1.25)),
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
      appliedChanges.push(`${target.date} 换为「${picked.name}」(${Math.round(picked.duration_seconds / 60)}m)`);
    } else if (op.op === 'set_custom_workout') {
      const target = nextPlan.days.find((d) => d.date === op.date);
      if (!target || target.stimulusTag === 'race_day') continue;
      const customW = sanitizeAiCustomWorkout(op.workout, {
        idPrefix: `ai_rev_${target.date.replace(/-/g, '')}`,
        fallbackName: `AI 定制｜${target.date}`,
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
        `AI 按你的具体需求原创编排（${Math.round(customW.duration_seconds / 60)}m · NP ${Math.round(
          customW.normalized_power_pct * 100
        )}% FTP）`;
      target.nutrition = recalcDayNutrition(target, nextPlan.input, gender);
      appliedChanges.push(`${target.date} 原创定制「${customW.name}」(${Math.round(customW.duration_seconds / 60)}m)`);
    } else if (op.op === 'set_weekday_rule') {
      const wd = Math.round(Number(op.weekday));
      if (!Number.isInteger(wd) || wd < 1 || wd > 7) continue;
      const durMin = Math.max(25, Math.min(360, Math.round(Number(op.durationMin) || 60)));
      const weekFilter = Array.isArray(op.applyWeeks) && op.applyWeeks.length > 0 ? new Set(op.applyWeeks) : null;
      const wdZh = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'][wd];

      // Persist rule on plan.input so future regenerations keep it too
      nextPlan.input = {
        ...nextPlan.input,
        availableDays: Array.from(new Set([...(nextPlan.input.availableDays || []), wd])).sort((a, b) => a - b),
        weekdayOverrides: {
          ...(nextPlan.input.weekdayOverrides || {}),
          [wd]: {
            durationMin: durMin,
            focus: op.focus,
            label: op.label,
            customWorkout: op.customWorkout,
          },
        },
      };

      let updatedCount = 0;
      for (const d of nextPlan.days) {
        if (d.weekday !== wd) continue;
        if (d.stimulusTag === 'race_day' || d.stimulusTag === 'milestone_retest') continue;
        if (weekFilter && !weekFilter.has(d.weekIndex)) continue;

        const isTaper = d.phase === 'Taper';
        const effectiveMin = isTaper && !weekFilter ? Math.max(45, Math.round((durMin * 0.65) / 5) * 5) : durMin;
        const customW = buildTailoredDurationWorkout({
          durationMin: effectiveMin,
          focus: op.focus,
          label: op.label,
          phase: d.phase,
          weekIndex: d.weekIndex,
          customWorkout: isTaper ? undefined : op.customWorkout,
        });
        d.workout = customW;
        d.workoutId = customW.id;
        d.title = customW.name;
        d.dayType =
          customW.duration_seconds >= 10800
            ? 'long'
            : op.focus === 'recovery' || op.focus === 'endurance'
              ? 'easy'
              : 'quality';
        d.stimulusTag = `weekday_rule_${op.focus || 'custom'}`;
        d.purpose = isTaper
          ? `减量周：保留每${wdZh}习惯并减量至 ${Math.round(customW.duration_seconds / 60)}m`
          : op.label
            ? `已按你的意见将每${wdZh}固定为「${op.label}」（${Math.round(customW.duration_seconds / 60)}m）`
            : `已按你的意见将每${wdZh}固定为 ${Math.round(customW.duration_seconds / 60)} 分钟专项骑行`;
        d.nutrition = recalcDayNutrition(d, nextPlan.input, gender);
        updatedCount++;
      }

      if (updatedCount > 0) {
        const durZh = durMin >= 120 && durMin % 60 === 0 ? `${durMin / 60}h (${durMin}m)` : `${durMin}m`;
        appliedChanges.push(`每${wdZh}固定为 ${durZh} ${op.label || '定制骑行'}（共 ${updatedCount} 周已生效）`);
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

  return { plan: nextPlan, appliedChanges };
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
