/**
 * Signal-Triggered Cycling Coaching Knowledge Graph (Serious-Cyclist Science Pack).
 * Instead of dumping a bloated manual into every prompt, each atomic node declares a deterministic
 * trigger function so only the Top 3-5 highly relevant sports-science rules are compiled per call.
 */
import type { CoachSurfaceId } from './contextCompiler.ts';
import type { AthleteDossier } from './athleteDossier.ts';
import type { MicronutrientAndFuelSignals, RideBiomechanicsAlert } from './diagnostics.ts';

export interface KnowledgeSignalContext {
  surface: CoachSurfaceId;
  userText: string;
  dossier: AthleteDossier;
  nutrSignals?: MicronutrientAndFuelSignals | null;
  biomech?: RideBiomechanicsAlert | null;
  isFatLossGoal: boolean;
}

export interface CoachingKnowledgeNode {
  id: string;
  domain: 'power' | 'load' | 'strength' | 'nutrition' | 'micronutrient' | 'biomech' | 'chrono' | 'psychology';
  trigger: (ctx: KnowledgeSignalContext) => number; // 0..1 relevance score
  ruleZh: string;
  ruleEn: string;
}

export const COACHING_KNOWLEDGE_NODES: CoachingKnowledgeNode[] = [
  {
    id: 'power.window_boundary_pollution',
    domain: 'power',
    trigger: (ctx) =>
      ctx.dossier.physiology.windowPollutionDetected || /60\s*分钟|续航|下坡|溜车|坡长/.test(ctx.userText) ? 1.0 : 0,
    ruleZh:
      '【功率窗口边界污染法则】45–55 分钟连续坡稳在 ≥93% FTP 但 60m 窗口骤降，是地形坡顶后下坡溜车稀释所致，严禁误判为“60m 续航短板”；抬升目标应聚焦整体功率曲线与 TIZ 密度。',
    ruleEn:
      '[Window Pollution Rule] A strong 45–55m climb plateau with a lower 60m window is descent coasting dilution, NOT a durability weakness.',
  },
  {
    id: 'load.high_volume_low_tiz',
    domain: 'load',
    trigger: (ctx) =>
      ctx.dossier.structure.isHighVolumeLowTiz &&
      (ctx.surface === 'plan_intake' || ctx.surface === 'daily_chat' || ctx.surface === 'opening_hook')
        ? 0.95
        : 0,
    ruleZh:
      '【高容量低 TIZ 瓶颈法则】周均 ≥8–12h、有氧底盘极厚但 90–105% 阈值有效时长(TIZ)不足 10% 时，卡平台不是练太少而是舒适区垃圾里程过多——核心杠杆是“微减冗余低质里程，置换为高质量阈值 TIZ 与大组高频拉扯”。',
    ruleEn:
      '[High-Volume Low-TIZ Rule] With ≥8h/wk strong aerobic base but <10% threshold TIZ, plateau comes from low stimulus density—shift redundant Z2 into quality TIZ.',
  },
  {
    id: 'nutrition.periodized_fuel_for_work',
    domain: 'nutrition',
    trigger: (ctx) =>
      ctx.isFatLossGoal &&
      (ctx.surface === 'nutrition_advice' || ctx.surface === 'daily_chat' || /减脂|缺口|碳水|断碳|减肥/.test(ctx.userText))
        ? 0.9
        : 0,
    ruleZh:
      '【健康减重周期化铁律】健康减脂发生在「休息日」和「≤90m 轻松 Z1/Z2 日」（-300~-450 kcal，车上纯水盐零胶）；阈值/VO2 质量课日坚持 0 缺口喂满碳水保瓦数；若明早有硬课，休息日晚餐必须垫 45–60g 碳水保肝糖原（严禁断碳）。',
    ruleEn:
      '[Fuel-for-Work Fat Loss] Concentrate fat-loss deficits on rest & easy Z1/Z2 days; fuel quality days at 0 deficit; pre-load dinner carbs before early morning hard sessions.',
  },
  {
    id: 'nutrition.evening_19_21_chrono',
    domain: 'chrono',
    trigger: (ctx) =>
      ctx.dossier.chrono.slotType === 'evening_fixed_end' || /19:00|7点到9点|9点结束|21:00|夜餐/.test(ctx.userText)
        ? 0.95
        : 0,
    ruleZh:
      '【19–21点晚课特异化营养】晚餐拆两段：17:00 骑前 1.5–2h 吃轻量碳水加餐（不吃重正餐防顶胃）；19:00–21:00 严禁含咖啡因胶/黑咖啡护睡眠；21:00 收工夜餐严格低脂快吸收（高油高脂会拖慢胃排空拉高夜间静息心率）。',
    ruleEn:
      '[19-21h Evening Rider Nutrition] Split dinner: light carb snack at ~17:00, ZERO evening caffeine to protect sleep, and low-fat fast-digesting recovery meal at 21:00.',
  },
  {
    id: 'micronutrient.iron_sodium_magnesium',
    domain: 'micronutrient',
    trigger: (ctx) =>
      ctx.nutrSignals?.ironDeficiencyWatch ||
      ctx.nutrSignals?.sodiumHeatRisk ||
      ctx.nutrSignals?.magnesiumCrampWatch ||
      /铁|白盐渍|抽筋|腿紧|电解质|钠|镁|犯困/.test(ctx.userText)
        ? 0.95
        : 0,
    ruleZh:
      '【耐力微量元素与水盐法则】① 长期无红肉减脂+同瓦心率上移/犯困：排查隐性缺铁(铁蛋白)，瘦牛肉/鸭血/猪肝配维C且错开咖啡浓茶 1–2h；② 衣服白盐渍/台子闷热解耦高：定量补钠 400–800mg/h + 最大风扇；③ 半夜腿紧抽动：晚餐深绿叶菜/坚果补镁。',
    ruleEn:
      '[Endurance Micronutrients] Zero-red-meat + elevated HR → check ferritin (lean beef/Vit C, separate coffee/tea 1-2h); salty sweat/drift → 400-800mg/h sodium + fan; night cramps → magnesium.',
  },
  {
    id: 'strength.cycling_synergy_and_doms',
    domain: 'strength',
    trigger: (ctx) =>
      /力量|深蹲|硬拉|保加利亚|分腿蹲|练腿|撸铁|单腿/.test(ctx.userText) ||
      ctx.surface === 'plan_intake' ||
      ctx.surface === 'plan_revise'
        ? 0.92
        : 0,
    ruleZh:
      '【骑行×力量协同法则】耐力骑手做低次数高负荷（3×5 @ RPE 8 留余力不力竭，提 FTP 还不粗腿）；排期遵守「同日合并（先骑后练）」或「关键爬坡/突破课前 ≥48h 避让」；DOMS 腿酸当天改 90–95rpm Z1 排酸；FTP 测试或 A 级赛前 7–10 天严禁保加利亚单腿蹲等强离心动作！',
    ruleEn:
      '[Cycling×Strength Synergy] Heavy low-rep (3×5 @ RPE 8) boosts FTP without bulk; pair same-day after key rides or ≥48h before climbs; flush DOMS at ≥90rpm Z1; BAN single-leg eccentrics 7–10d before tests/A-races.',
  },
  {
    id: 'biomech.cadence_and_lr_radar',
    domain: 'biomech',
    trigger: (ctx) =>
      Boolean(ctx.biomech?.cadenceCollapseFlag || ctx.biomech?.lrAlertKind) ||
      ctx.surface === 'ride_review'
        ? 0.85
        : 0,
    ruleZh:
      '【生物力学预警法则】踏频往往比功率更早暴露疲劳：组间踏频掉 8–10 转以上说明开始挂重齿比费力蹬踏；双边 L/R 平衡 <46%（一侧卸载）或 >53%（代偿超载）常比膝痛早 2 天出现，须第一时间联动旧伤史提醒退挡拉高到 90 转以上轻快踩踏护膝。',
    ruleEn:
      '[Biomechanics Radar] Cadence drop ≥8-10rpm signals grinding fatigue earlier than watts; L/R <46% or >53% precedes knee pain by ~2 days—trigger ≥90rpm knee protection.',
  },
  {
    id: 'chrono.personal_sleep_norm',
    domain: 'chrono',
    trigger: (ctx) =>
      ctx.dossier.chrono.sleepRecoveryVerdict === 'green_personal_norm' ||
      /睡了|睡眠|小时|入睡/.test(ctx.userText)
        ? 0.8
        : 0,
    ruleZh:
      '【个人睡眠基线法则】评估恢复永远对照该车手自己的常态睡眠中位数（如习惯睡 6.5h 且 HRV/RHR 正常即为绿灯），绝不用死板的 8 小时大众教条误判疲劳。',
    ruleEn:
      '[Personal Sleep Baseline] Judge recovery against the rider’s own habitual sleep norm + HRV/RHR, never a rigid 8h textbook rule.',
  },
];

export function selectTriggeredKnowledgeNodes(
  ctx: KnowledgeSignalContext,
  locale: 'zh' | 'en' = 'zh',
  limit = 5
): string[] {
  const scored = COACHING_KNOWLEDGE_NODES.map((node) => ({
    node,
    score: node.trigger(ctx),
  }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return scored.map((x) => (locale === 'en' ? x.node.ruleEn : x.node.ruleZh));
}
