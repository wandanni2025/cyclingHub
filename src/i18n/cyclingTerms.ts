import type {
  ActivityRecord,
  DayType,
  HexagonDimensionKey,
  NutritionGoal,
  PlanPhase,
  RaceType,
  Zone,
} from '../types';
import type { Locale } from './types';

export const ZONE_LABELS_I18N: Record<Locale, Record<Zone, string>> = {
  zh: {
    Z1: '恢复',
    Z2: '耐力',
    Z3: '节奏',
    Z4: '阈值',
    Z5: 'VO2max',
    Z6: '无氧',
    Z7: '神经肌肉',
  },
  en: {
    Z1: 'Recovery',
    Z2: 'Endurance',
    Z3: 'Tempo',
    Z4: 'Threshold',
    Z5: 'VO2max',
    Z6: 'Anaerobic',
    Z7: 'Neuromuscular',
  },
};

export const TAG_LABELS_I18N: Record<Locale, Record<string, string>> = {
  zh: {
    interval: '间歇',
    endurance: '耐力',
    threshold: '阈值',
    sweetspot: '甜区',
    vo2max: 'VO2max',
    tempo: '节奏',
    anaerobic: '无氧',
    recovery: '恢复',
    sprint: '冲刺',
    test: '测试',
    base: '基础',
    build: '进阶',
    specialty: '专项',
    polarized: '两极化',
    training_plan: '训练计划',
    'training-plan': '训练计划',
    '爬坡': '爬坡',
    '专项': '专项',
    '低踏频': '低踏频',
    '比赛模拟': '比赛模拟',
    'over-under': 'Over-Under',
    '重复': '重复间歇',
    sufferfest: 'Sufferfest',
    zwift: 'Zwift',
    general: '综合',
    custom: '自定义',
    climbing: '爬坡',
    race: '比赛模拟',
  },
  en: {
    interval: 'Intervals',
    endurance: 'Endurance',
    threshold: 'Threshold',
    sweetspot: 'Sweet Spot',
    vo2max: 'VO2max',
    tempo: 'Tempo',
    anaerobic: 'Anaerobic',
    recovery: 'Recovery',
    sprint: 'Sprint',
    test: 'FTP Test',
    base: 'Base',
    build: 'Build',
    specialty: 'Specialty',
    polarized: 'Polarized',
    training_plan: 'Training Plan',
    'training-plan': 'Training Plan',
    '爬坡': 'Climbing',
    '专项': 'Specialty',
    '低踏频': 'Low Cadence',
    '比赛模拟': 'Race Sim',
    'over-under': 'Over-Unders',
    '重复': 'Repeats',
    sufferfest: 'Sufferfest',
    zwift: 'Zwift',
    general: 'General',
    custom: 'Custom',
    climbing: 'Climbing',
    race: 'Race Sim',
  },
};

export function getTagLabel(tag: string, locale: Locale): string {
  const dict = TAG_LABELS_I18N[locale];
  return dict[tag] || dict[tag.toLowerCase()] || tag;
}

export const DIMENSION_LABELS_I18N: Record<
  HexagonDimensionKey,
  { zh: string; zhShort: string; en: string; enShort: string }
> = {
  sprint: { zh: '5秒冲刺', zhShort: '冲刺', en: '5s Sprint Power', enShort: 'Sprint' },
  anaerobic: { zh: '1分钟无氧', zhShort: '无氧', en: '1m Anaerobic Capacity', enShort: 'Anaerobic' },
  vo2max: { zh: '5分钟最大摄氧', zhShort: 'VO2max', en: '5m VO2max Power', enShort: 'VO2max' },
  threshold: { zh: '20分钟阈值', zhShort: '阈值', en: '20m Threshold (FTP)', enShort: 'Threshold' },
  climbing: { zh: '爬坡功重比', zhShort: '爬坡', en: 'Climbing W/kg', enShort: 'Climbing' },
  durability: { zh: '有氧耐久', zhShort: '耐力', en: 'Aerobic Durability', enShort: 'Durability' },
};

export function getDimensionLabel(key: HexagonDimensionKey, locale: Locale, short = false): string {
  const d = DIMENSION_LABELS_I18N[key];
  if (!d) return key;
  if (locale === 'en') return short ? d.enShort : d.en;
  return short ? d.zhShort : d.zh;
}

export const STIMULUS_LABELS_I18N: Record<ActivityRecord['stimulusClass'], Record<Locale, string>> = {
  recovery: { zh: '主动恢复（Z1 轻松排酸）', en: 'Active Recovery (Z1 Easy)' },
  endurance: { zh: '有氧耐力打底（Z2）', en: 'Aerobic Endurance (Z2 Base)' },
  tempo_threshold: { zh: '阈值/节奏质量刺激', en: 'Tempo / Threshold Quality' },
  vo2_climb: { zh: 'VO2max / 爬坡高强度刺激', en: 'VO2max / Climb Intensity' },
  race_stochastic: { zh: '比赛/拉扯高频变动刺激', en: 'Race / Stochastic Surge Load' },
  mixed_quality: { zh: '长距离混合质量刺激', en: 'Long Mixed Quality Ride' },
};

export const DAY_TYPE_LABELS_I18N: Record<DayType, Record<Locale, string>> = {
  rest: { zh: '休息日', en: 'Rest Day' },
  easy: { zh: '轻松骑', en: 'Easy Ride' },
  quality: { zh: '质量课', en: 'Quality Session' },
  long: { zh: '长距离有氧', en: 'Long Endurance' },
};

export const NUTRITION_GOAL_LABELS_I18N: Record<NutritionGoal, Record<Locale, string>> = {
  fat_loss: { zh: '健康减脂', en: 'Lean Cut' },
  maintain: { zh: '保持体能', en: 'Maintain' },
  performance: { zh: '表现增能', en: 'Performance' },
};

export const RACE_TYPE_LABELS_I18N: Record<RaceType, Record<Locale, string>> = {
  climb: { zh: '爬坡赛', en: 'Hill Climb' },
  gran_fondo: { zh: '格兰芬多 / 长距离综合赛', en: 'Gran Fondo' },
  lake_endurance: { zh: '绕湖 / 平路耐力赛', en: 'Flat Endurance / Century' },
  criterium: { zh: '绕圈赛', en: 'Criterium' },
};

export const PLAN_PHASE_LABELS_I18N: Record<PlanPhase, Record<Locale, string>> = {
  Capacity: { zh: '容量构建', en: 'Capacity' },
  Specificity: { zh: '专项强化', en: 'Specificity' },
  Simulation: { zh: '赛事模拟', en: 'Simulation' },
  Taper: { zh: '赛前减量', en: 'Taper' },
};

export const WEEKDAY_SHORT_I18N: Record<Locale, Record<number, string>> = {
  zh: { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' },
  en: { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 7: 'Sun' },
};

export const WEEKDAY_HEADERS_MON_I18N: Record<Locale, string[]> = {
  zh: ['一', '二', '三', '四', '五', '六', '日'],
  en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
};

export const RIDER_TYPE_ZH_TO_EN: Record<string, string> = {
  冲刺手: 'Sprinter',
  爆发型车手: 'Puncheur',
  无氧型车手: 'Puncheur',
  古典赛猛将: 'Puncheur',
  计时赛专家: 'Time Trialist',
  TT专家: 'Time Trialist',
  TT手: 'Time Trialist',
  巡航手: 'Rouleur',
  全能车手: 'All-Rounder',
  全能型车手: 'All-Rounder',
  爬坡手: 'Climber',
  山地爬坡手: 'Climber',
  耐力型车手: 'Rouleur',
  超长耐力车手: 'Endurance Specialist',
};

export function translateRiderType(riderType: string, riderTypeEn: string | undefined, locale: Locale): string {
  if (locale === 'zh') return riderType;
  if (riderTypeEn && riderTypeEn.trim() && !/[\u4e00-\u9fa5]/.test(riderTypeEn)) return riderTypeEn;
  return RIDER_TYPE_ZH_TO_EN[riderType] || 'All-Rounder';
}

export function translateCohortProvince(province: string, locale: Locale): string {
  if (locale === 'zh') return province;
  if (!province || province === 'ALL' || province === '全国') return 'Global / All';
  const map: Record<string, string> = {
    上海: 'Shanghai',
    北京: 'Beijing',
    浙江: 'Zhejiang',
    江苏: 'Jiangsu',
    广东: 'Guangdong',
    四川: 'Sichuan',
    重庆: 'Chongqing',
    山东: 'Shandong',
    湖北: 'Hubei',
    湖南: 'Hunan',
    福建: 'Fujian',
    陕西: 'Shaanxi',
    安徽: 'Anhui',
    河南: 'Henan',
    河北: 'Hebei',
    辽宁: 'Liaoning',
    云南: 'Yunnan',
    广西: 'Guangxi',
    江西: 'Jiangxi',
    天津: 'Tianjin',
    台湾: 'Taiwan',
    香港: 'Hong Kong',
    海外: 'Overseas',
  };
  return map[province] || province;
}

export function translateWorkoutCategory(category: string, locale: Locale): string {
  return getTagLabel(category, locale);
}

/**
 * Translate common Chinese backend work-block kind labels into authentic English cycling terms.
 */
export function translateBlockKind(kind: string, locale: Locale): string {
  if (locale === 'zh') return kind;
  const map: Record<string, string> = {
    冲刺: 'Sprint',
    无氧: 'Anaerobic',
    VO2max: 'VO2max',
    爬坡阈值: 'Climb Threshold',
    阈值: 'Threshold',
    甜区: 'Sweet Spot',
    节奏: 'Tempo',
    耐力: 'Endurance',
    恢复: 'Recovery',
    陡坡发力: 'Steep Surge',
    长坡稳定: 'Steady Climb',
    间歇做功: 'Interval Effort',
    平路巡航: 'Flat Tempo',
    拉扯: 'Surge',
    综合做功: 'Mixed Effort',
  };
  for (const [zh, en] of Object.entries(map)) {
    if (kind === zh) return en;
  }
  if (/[\u4e00-\u9fa5]/.test(kind)) {
    return kind
      .replace(/陡坡/g, 'Steep ')
      .replace(/长坡/g, 'Long Climb ')
      .replace(/爬坡/g, 'Climb ')
      .replace(/冲刺/g, 'Sprint ')
      .replace(/无氧/g, 'Anaerobic ')
      .replace(/阈值/g, 'Threshold ')
      .replace(/甜区/g, 'Sweet Spot ')
      .replace(/节奏/g, 'Tempo ')
      .replace(/耐力/g, 'Endurance ')
      .replace(/恢复/g, 'Recovery ')
      .replace(/间歇/g, 'Interval ')
      .replace(/发力/g, 'Effort ')
      .replace(/做功/g, 'Effort ')
      .trim();
  }
  return kind;
}

export function formatCohortLabelEn(params: {
  gender: 'ALL' | 'M' | 'F';
  weightBand: string;
  ageGroup: string;
  province: string;
}): string {
  const parts: string[] = [];
  if (params.gender === 'M') parts.push('Men');
  else if (params.gender === 'F') parts.push('Women');
  else parts.push('All Genders');

  if (params.ageGroup !== 'ALL') parts.push(params.ageGroup);
  if (params.weightBand !== 'ALL') parts.push(`${params.weightBand} kg`);
  if (params.province && params.province !== 'ALL' && params.province !== '全国') {
    parts.push(translateCohortProvince(params.province, 'en'));
  }
  return parts.join(' · ');
}

/**
 * Exact dictionary for all 94 Chinese tokens found across the 956-workout catalog names,
 * ordered longest-first so compound terms translate naturally without fragmenting.
 */
const WORKOUT_NAME_ZH_TO_EN: Array<[string, string]> = [
  ['递减金字塔间歇', 'Descending Pyramid'],
  ['一小时阈值巡航', '1-Hour Threshold Cruise'],
  ['冲刺无氧混合', 'Sprint & Anaerobic Mix'],
  ['无氧突围间歇', 'Anaerobic Breakaway'],
  ['无氧重复间歇', 'Anaerobic Repeats'],
  ['神经肌肉冲刺', 'Neuromuscular Sprint'],
  ['站姿起脚冲刺', 'Standing Sprint'],
  ['最大有氧突击', 'Max Aerobic Burst'],
  ['长时阈值过欠', 'Long Over-Unders'],
  ['节奏恢复间歇', 'Tempo Recovery Intervals'],
  ['短时有氧耐力', 'Short Aerobic Endurance'],
  ['格兰芬多耐力', 'Gran Fondo Endurance'],
  ['格兰芬多间歇', 'Gran Fondo Intervals'],
  ['递减金字塔', 'Descending Pyramid'],
  ['甜区负分段', 'Negative-Split Sweet Spot'],
  ['低心率有氧', 'Low-HR Aerobic'],
  ['紧凑甜区', 'Compact Sweet Spot'],
  ['经典甜区', 'Classic Sweet Spot'],
  ['甜区变速', 'Variable Sweet Spot'],
  ['持续阈值', 'Sustained Threshold'],
  ['紧凑阈值', 'Compact Threshold'],
  ['经典阈值', 'Classic Threshold'],
  ['阈值加压', 'Threshold Progression'],
  ['阈值巩固', 'Threshold Consolidation'],
  ['阈值耐力', 'Threshold Endurance'],
  ['阈值过欠', 'Over-Unders'],
  ['无氧间歇', 'Anaerobic Intervals'],
  ['主动恢复', 'Active Recovery'],
  ['轻松恢复', 'Easy Recovery'],
  ['有氧基础', 'Aerobic Base'],
  ['有氧耐力', 'Aerobic Endurance'],
  ['稳态有氧', 'Steady Aerobic'],
  ['渐进有氧', 'Progressive Aerobic'],
  ['稳态耐力', 'Steady Endurance'],
  ['长骑耐力', 'Long Endurance'],
  ['稳态巡航', 'Steady Cruise'],
  ['持续巡航', 'Sustained Cruise'],
  ['紧凑巡航', 'Compact Cruise'],
  ['高效巡航', 'Efficient Cruise'],
  ['低压巡航', 'Easy Cruise'],
  ['稳态输出', 'Steady Output'],
  ['高强输出', 'Hard Output'],
  ['高强间歇', 'Hard Intervals'],
  ['高效间歇', 'Efficient Intervals'],
  ['专项间歇', 'Specialty Intervals'],
  ['升降间歇', 'Pyramid Intervals'],
  ['阶梯间歇', 'Ladder Intervals'],
  ['间歇巩固', 'Interval Build'],
  ['节奏切换', 'Tempo Shifts'],
  ['节奏突击', 'Tempo Burst'],
  ['短时节奏', 'Short Tempo'],
  ['赛前激活', 'Pre-Race Openers'],
  ['赛前热身', 'Pre-Race Warmup'],
  ['赛前评估', 'Race Assessment'],
  ['终点突围', 'Finale Breakaway'],
  ['变速冲刺', 'Variable Sprints'],
  ['变速拉扯', 'Surge Attacks'],
  ['高频拉扯', 'High-Frequency Surges'],
  ['短时拉扯', 'Short Surges'],
  ['爆发重复', 'Explosive Repeats'],
  ['冲刺爆发', 'Sprint Power'],
  ['坡度爬升', 'Gradient Climb'],
  ['阶梯爬升', 'Step Climb'],
  ['阶梯拉升', 'Step Ramp'],
  ['阶梯降时', 'Descending Ladder'],
  ['渐进发力', 'Progressive Build'],
  ['渐进唤醒', 'Progressive Opener'],
  ['高开稳持', 'Hard Start Steady Hold'],
  ['上下切换', 'Over-Unders'],
  ['踏频练习', 'Cadence Drills'],
  ['分钟测试', 'min Test'],
  ['低压排酸', 'Easy Flush'],
  ['短时排酸', 'Quick Flush'],
  ['高效刺激', 'Targeted Stimulus'],
  ['微间歇', 'Micro-Intervals'],
  ['金字塔', 'Pyramid'],
  ['长间歇', 'Long Intervals'],
  ['甜区', 'Sweet Spot'],
  ['阈值', 'Threshold'],
  ['无氧', 'Anaerobic'],
  ['节奏', 'Tempo'],
  ['间歇', 'Intervals'],
  ['巡航', 'Cruise'],
  ['稳态', 'Steady'],
  ['紧凑', 'Compact'],
  ['标准', 'Standard'],
  ['测试', 'Test'],
  ['模拟', 'Sim'],
  ['主课', 'Main Set'],
  ['交替', 'Alternating'],
  ['渐进', 'Progressive'],
  ['全力', 'All-Out'],
  ['爆发', 'Explosive'],
  ['排酸', 'Flush'],
];

export function localizeWorkoutName(name: string, locale: Locale): string {
  if (!name || locale !== 'en' || !/[\u4e00-\u9fa5]/.test(name)) return name;
  let out = name;
  for (const [zh, en] of WORKOUT_NAME_ZH_TO_EN) {
    if (out.includes(zh)) {
      out = out.split(zh).join(en);
    }
  }
  return out.replace(/\s+/g, ' ').replace(/\s*·\s*/g, ' · ').trim();
}

export function localizeWorkoutDescription(desc: string | undefined, locale: Locale): string {
  if (!desc || locale !== 'en' || !/[\u4e00-\u9fa5]/.test(desc)) return desc || '';
  if (desc.includes('骑行台 Fondo Bambino W1D2')) {
    return desc.replace(/骑行台/g, 'Indoor Trainer');
  }
  return desc;
}

const SHORT_MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * Formats a YYYY-MM-DD date as a short localized label (e.g. "12月28日" / "Dec 28"),
 * adding the year only when it differs from `referenceYmd`.
 */
export function formatShortDateLabel(
  ymd: string,
  locale: Locale,
  referenceYmd?: string
): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || '').trim());
  if (!m) return String(ymd || '').slice(0, 10);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const refYearMatch = /^(\d{4})-/.exec(String(referenceYmd || '').trim());
  const includeYear = Boolean(refYearMatch && Number(refYearMatch[1]) !== year);
  if (locale === 'en') {
    const mon = SHORT_MONTHS_EN[month - 1] || `${month}`;
    return includeYear ? `${mon} ${day}, ${year}` : `${mon} ${day}`;
  }
  return includeYear ? `${year}年${month}月${day}日` : `${month}月${day}日`;
}
