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
