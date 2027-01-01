/**
 * Serious-Cyclist Pre-Diagnostics Engine:
 * 1. scanNutritionAndMicronutrientSignals() — 72h glycogen ledger, 10-14d red-meat/iron/coffee radar,
 *    sweat sodium/heat drift radar, magnesium/cramps radar, evening 19-21h chrono-nutrition rules.
 * 2. diagnoseDeadLegs() — 6-layer deterministic root-cause differential diagnosis for "我今天为什么骑不动".
 * 3. analyzeRideBiomechanics() — intra-ride cadence collapse (hard pedaling) & L/R balance knee-unloading warning.
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CoachMemoryProfile,
  DailyNutritionDashboard,
  MealLogEntry,
  MicronutrientLogEntry,
  StrengthActivityRecord,
} from '../../../src/types.ts';
import type { AthleteDossier } from './athleteDossier.ts';

function daysBetween(olderYmd: string, newerYmd: string): number {
  const t1 = Date.parse(`${olderYmd.slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${newerYmd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 999;
  return Math.round((t2 - t1) / 86_400_000);
}

export interface MicronutrientAndFuelSignals {
  glycogenDepletionLikely: boolean;
  glycogenEvidenceZh: string | null;
  todayCarbsSufficient: boolean;
  ironDeficiencyWatch: boolean;
  ironEvidenceZh: string | null;
  sodiumHeatRisk: boolean;
  sodiumEvidenceZh: string | null;
  magnesiumCrampWatch: boolean;
  magnesiumEvidenceZh: string | null;
  eveningNoCaffeineRuleZh: string | null;
  creatineWaterNoteZh?: string | null;
  micronutrientSummary14dZh?: string | null;
  /** Meal-logging completeness telemetry: NEVER infer deficit from unlogged / partial days */
  loggedDays14d: number;
  todayLoggedMealsCount: number;
  todayIsFullDayLog: boolean;
}

export interface DeadLegsDiagnosis {
  triggered: boolean;
  primaryCause:
    | 'glycogen_depletion'
    | 'sleep_heat_sodium_drift'
    | 'chronic_iron_micronutrient'
    | 'strength_doms'
    | 'luteal_phase_shift'
    | 'acute_load'
    | null;
  verdictDirectiveZh: string | null;
}

export interface RideBiomechanicsAlert {
  cadenceDropRpm: number | null;
  cadenceFromTo: [number, number] | null;
  cadenceCollapseFlag: boolean;
  lrBalancePct: number | null;
  lrAlertKind: 'unloading' | 'overload' | null;
  directiveZh: string | null;
  directiveEn: string | null;
}

const RED_MEAT_RE = /牛肉|牛排|瘦牛|牛腩|牛腱|肥牛|猪肝|羊肝|鸭血|猪血|红肉|羊肉|猪肉|里脊|排骨|beef|steak|liver|lamb|pork/i;
const COFFEE_TEA_RE = /美式|咖啡|拿铁|浓茶|红茶|绿茶|乌龙|coffee|latte|espresso|tea/i;
const MAIN_MEAL_SLOTS = new Set(['breakfast', 'lunch', 'dinner']);

function countMainMealSlots(meals: MealLogEntry[] | undefined | null): number {
  if (!Array.isArray(meals) || meals.length === 0) return 0;
  const seen = new Set<string>();
  for (const m of meals) {
    if (m && MAIN_MEAL_SLOTS.has(m.slot)) seen.add(m.slot);
  }
  return seen.size;
}

export function scanNutritionAndMicronutrientSignals(params: {
  todayYmd: string;
  weightKg: number;
  gender?: 'M' | 'F';
  activities: ActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
  todayDashboard?: DailyNutritionDashboard | null;
  userMessage?: string;
  dossier: AthleteDossier;
}): MicronutrientAndFuelSignals {
  const {
    todayYmd,
    weightKg,
    gender,
    nutritionLogs,
    micronutrientLogs,
    todayDashboard,
    userMessage = '',
    dossier,
  } = params;
  const activities = Array.isArray(params.activities) ? params.activities : [];
  const safeW = Math.max(40, weightKg || 65);

  // 1. 72h Glycogen Ledger (STRICT LOGGED-ONLY RULE: "没记 ≠ 没吃")
  // Never diagnose carb starvation just because the rider didn't log meals or only logged 1 partial meal!
  const bigRide48h = activities.find((a) => {
    const d = daysBetween(a.date, todayYmd);
    return d >= 1 && d <= 2 && a.workKj >= 1700;
  });
  const yesterdayYmd = new Date(Date.parse(`${todayYmd}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const yesterdayMeals = nutritionLogs?.[yesterdayYmd] || [];
  const yesterdayCarbG = yesterdayMeals.reduce((s, m) => s + (m.carbG || 0), 0);
  const yesterdayKcal = yesterdayMeals.reduce((s, m) => s + (m.totalKcal || 0), 0);
  const yesterdayMainSlots = countMainMealSlots(yesterdayMeals);
  const yesterdayHasCompleteLog = yesterdayMainSlots >= 2 && yesterdayKcal >= 600;

  const todayMeals = todayDashboard?.meals || [];
  const todayLoggedMealsCount = todayMeals.length;
  const todayMainSlots = countMainMealSlots(todayMeals);
  const todayIsFullDayLog = todayMainSlots >= 3;
  const todayMealsText = todayMeals.map((m) => m.rawText).join('；');
  const textMentionsLowCarbYesterday = /昨日.{0,12}(?:1[0-7]\d|9\d)\s*g\s*碳水|低碳|断碳|刷脂.{0,8}没吃够|没吃主食|没怎么吃碳水/i.test(
    `${todayMealsText} ${userMessage}`
  );
  const todayConsumedCarbG = todayDashboard?.consumed?.carbG ?? 0;
  const todayCarbsSufficient = todayLoggedMealsCount > 0 && todayConsumedCarbG >= safeW * 3.0;

  const confirmedYesterdayLowCarb = yesterdayHasCompleteLog && yesterdayCarbG < safeW * 2.8;
  const confirmedTodayFullDayLowCarb = todayIsFullDayLog && todayConsumedCarbG < safeW * 2.2;

  const lowCarbAfterBigRide =
    Boolean(bigRide48h) &&
    (confirmedYesterdayLowCarb || textMentionsLowCarbYesterday || confirmedTodayFullDayLowCarb);

  const glycogenDepletionLikely = lowCarbAfterBigRide && !todayCarbsSufficient;
  const glycogenEvidenceZh = glycogenDepletionLikely && bigRide48h
    ? `跨天糖原账本警报：${daysBetween(bigRide48h.date, todayYmd)}天前「${bigRide48h.name}」刚消耗 ${bigRide48h.workKj} kJ，而已记录饮食显示碳水回填不足（${
        confirmedYesterdayLowCarb
          ? `昨日已记三餐仅 ${yesterdayCarbG}g 碳水`
          : textMentionsLowCarbYesterday
            ? todayMealsText
              ? `餐食备注显示：${todayMealsText.slice(0, 60)}`
              : '昨日减脂碳水严重偏低'
            : `今日已记全天餐食仅 ${todayConsumedCarbG}g 碳水`
      }），肌糖原槽处于亏空状态！`
    : null;

  // 2. 10-14d Red-Meat / Iron / Ferritin + Coffee/Tea + Real Micronutrient Supplement Logs Radar
  let loggedDaysCount = 0;
  let totalLoggedMeals = 0;
  let redMeatMeals = 0;
  let coffeeTeaMeals = 0;
  if (nutritionLogs) {
    for (const [d, list] of Object.entries(nutritionLogs)) {
      const gap = daysBetween(d, todayYmd);
      if (gap >= 0 && gap <= 14 && Array.isArray(list) && list.length > 0) {
        loggedDaysCount++;
        for (const m of list) {
          totalLoggedMeals++;
          const txt = `${m.rawText || ''} ${(m.items || []).map((i) => i.name).join(' ')}`;
          if (RED_MEAT_RE.test(txt)) redMeatMeals++;
          if (COFFEE_TEA_RE.test(txt)) coffeeTeaMeals++;
        }
      }
    }
  }
  const microCounts14d: Record<string, number> = {};
  let lateCaffeineLoggedRecently = false;
  if (micronutrientLogs) {
    for (const [d, list] of Object.entries(micronutrientLogs)) {
      const gap = daysBetween(d, todayYmd);
      if (gap >= 0 && gap <= 14 && Array.isArray(list)) {
        for (const entry of list) {
          if (!entry?.key) continue;
          microCounts14d[entry.key] = (microCounts14d[entry.key] || 0) + 1;
          if (entry.key === 'caffeine' && gap <= 1 && entry.timing === 'evening') {
            lateCaffeineLoggedRecently = true;
          }
        }
      }
    }
  }
  const ironSuppDays14d = microCounts14d.iron || 0;
  const userExplicitlyMentionsNoRedMeat = /不吃红肉|没吃红肉|吃素|全吃鸡胸|只吃鸡胸/i.test(userMessage);
  const chronicHrUp = (dossier.baselines.chronicHrShiftBpm ?? 0) >= 4;
  // Require genuine multi-day logged evidence (>=5 logged days & >=10 meals) or explicit user statement — never judge 14d iron from 1 single day's partial log!
  const zeroRedMeatPattern =
    ironSuppDays14d < 3 &&
    ((loggedDaysCount >= 5 && totalLoggedMeals >= 10 && redMeatMeals === 0) ||
      (userExplicitlyMentionsNoRedMeat && chronicHrUp));
  const ironDeficiencyWatch =
    zeroRedMeatPattern && (gender === 'F' || todayDashboard?.budget.goal === 'fat_loss' || chronicHrUp);

  const ironEvidenceZh = ironDeficiencyWatch
    ? `跨日营养×生理交叉雷达【高危隐性缺铁/铁蛋白警报】：近两周同瓦数(${dossier.baselines.z2BaselineWatts ?? '~'}W)有氧心率持续偏高 +${dossier.baselines.chronicHrShiftBpm ?? 5} bpm（而 TSB ${dossier.baselines.tsb >= 0 ? '+' : ''}${dossier.baselines.tsb} 已回正，绝非短期训练过劳），叠加饮食记录几乎清一色鸡胸/鸡蛋/蛋白粉/燕麦（${loggedDaysCount >= 5 ? `连续 ${loggedDaysCount} 天零红肉` : '长期缺红肉'}）且伴随餐后咖啡/浓茶${coffeeTeaMeals > 0 ? `(${coffeeTeaMeals}次)` : ''}阻断铁吸收。必须明确指出隐性缺铁/血清铁蛋白偏低风险，建议每周换 2–3 顿瘦牛肉/鸭血/猪肝配维C蔬果，且前后 1–2 小时错开咖啡浓茶，持续犯困建议体检加查血清铁蛋白与维D（不越界开处方药）。`
    : null;

  // 3. Sodium / Heat Drift Radar
  const latestTodayRide = activities.find((a) => a.date === todayYmd);
  const highDriftToday = Boolean(latestTodayRide && (latestTodayRide.decouplingPct ?? 0) >= 6.0);
  const isIndoorToday = Boolean(latestTodayRide && (latestTodayRide.isTrainer || latestTodayRide.sportType === 'VirtualRide'));
  const userMentionsSaltSweat = /白盐渍|盐渍|出汗|抽筋|高盐|只喝白水|纯水/i.test(userMessage);
  const sodiumHeatRisk =
    userMentionsSaltSweat ||
    (highDriftToday && (dossier.biomechanics.hasHighSaltSweat || isIndoorToday)) ||
    (highDriftToday && todayCarbsSufficient);

  const sodiumEvidenceZh = sodiumHeatRisk
    ? `高盐汗与室内散热掉钠警报：${dossier.biomechanics.hasHighSaltSweat ? '该车手有明显高盐汗/白盐渍体质' : '存在室内高出汗排钠风险'}${
        highDriftToday && latestTodayRide ? `，本场解耦高达 ${latestTodayRide.decouplingPct}%` : ''
      }${todayCarbsSufficient ? `（今日已摄入 ${todayConsumedCarbG}g 碳水充足，严禁误诊为缺碳水！）` : ''}。必须明确指出室内风扇开最大散热 + 水壶定量补钠（每小时 400–800mg 钠 / 淡盐水或电解质粉）以防血浆容量骤降引发心率炸裂。`
    : null;

  // 4. Magnesium / Night Cramp Radar
  const magnesiumCrampWatch = /小腿.{0,6}(?:紧|抽|酸)|抽动|抽筋|入睡浅|眼皮跳/i.test(userMessage);
  const magnesiumEvidenceZh = magnesiumCrampWatch
    ? '镁/电解质信号：夜间小腿发紧抽动指向高出汗期镁与电解质流失，建议晚餐增加深绿叶菜（菠菜/小白菜）+ 一小把南瓜籽/坚果，或睡前温和补充甘氨酸镁。'
    : null;

  // 5. Evening 19:00-21:00 Chrono-Nutrition Rules
  const eveningNoCaffeineRuleZh =
    dossier.chrono.slotType === 'evening_fixed_end' || /19:00|7点到9点|9点结束|21:00/.test(userMessage)
      ? `晚课固定收工生物钟营养铁律（${dossier.chrono.dailyWindowSummaryZh}；体重 ${safeW}kg，个人常态睡眠 ${dossier.chrono.habitualSleepHours}h）：① 16:30–17:30 骑前 1.5–2h 吃轻量易消化碳水加餐（约 ${Math.round(safeW * 0.8)}–${Math.round(safeW * 1.0)}g 碳水，避免临上车吃正餐顶胃）；② 19:00–21:00 骑中请明确写清「选无咖啡因胶、避开含咖啡因胶与黑咖啡」（距 ${dossier.chrono.typicalBedtimeHHMM || '23:30'} 入睡太近必毁深睡与次日 HRV）；③ 21:00 收工后夜餐必须「低脂、快吸收、好消化」（约 ${Math.round(safeW * 0.9)}–${Math.round(safeW * 1.2)}g 快碳 + ${Math.round(safeW * 0.5)}–${Math.round(safeW * 0.6)}g 乳清/清蒸鱼等低脂蛋白，严禁高油高脂拖慢胃排空拉高夜间静息心率）。`
      : null;

  // 6. Creatine intracellular water retention guard & 14d micronutrient adherence summary
  const creatineActive = Boolean(dossier.biomechanics.usesCreatine || (microCounts14d.creatine || 0) >= 1);
  const creatineWaterNoteZh = creatineActive
    ? '肌酸服用记录：该车手正在补充肌酸，减脂期若秤上体重微涨 0.8–1.5kg 属肌细胞储水正常现象，严禁误判减脂停滞！'
    : null;

  const microParts: string[] = [];
  if (microCounts14d.sodium) microParts.push(`钠/电解质 ${microCounts14d.sodium}天`);
  if (microCounts14d.iron) microParts.push(`铁 ${microCounts14d.iron}天`);
  if (microCounts14d.magnesium) microParts.push(`镁 ${microCounts14d.magnesium}天`);
  if (microCounts14d.vitamin_d) microParts.push(`维D/钙 ${microCounts14d.vitamin_d}天`);
  if (microCounts14d.creatine) microParts.push(`肌酸 ${microCounts14d.creatine}天`);
  if (microCounts14d.caffeine) microParts.push(`咖啡因 ${microCounts14d.caffeine}天`);
  const micronutrientSummary14dZh =
    microParts.length > 0
      ? `近 14 天微量元素/补剂打卡：${microParts.join(' · ')}${lateCaffeineLoggedRecently ? '（注意：近 48h 存在晚间咖啡因记录）' : ''}`
      : null;

  return {
    glycogenDepletionLikely,
    glycogenEvidenceZh,
    todayCarbsSufficient,
    ironDeficiencyWatch,
    ironEvidenceZh,
    sodiumHeatRisk,
    sodiumEvidenceZh,
    magnesiumCrampWatch,
    magnesiumEvidenceZh,
    eveningNoCaffeineRuleZh,
    creatineWaterNoteZh,
    micronutrientSummary14dZh,
    loggedDays14d: loggedDaysCount,
    todayLoggedMealsCount,
    todayIsFullDayLog,
  };
}

/**
 * 6-Layer Differential Diagnosis Engine for "我今天为什么骑不动".
 */
export function diagnoseDeadLegs(params: {
  userMessage: string;
  todayYmd: string;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  dossier: AthleteDossier;
  nutrSignals: MicronutrientAndFuelSignals;
  brain?: CoachBrainState | null;
}): DeadLegsDiagnosis {
  const { userMessage, todayYmd, activities, strengthActivities, dossier, nutrSignals, brain } = params;
  const triggered = /骑不动|踩不动|顶不住|崩了|使不上劲|没劲|腿沉|腿软|心率.*(?:上不去|飙|降不下来)|老犯困/i.test(
    userMessage
  );
  if (!triggered) {
    return { triggered: false, primaryCause: null, verdictDirectiveZh: null };
  }

  const todayRide = activities.find((a) => a.date === todayYmd);
  const lowHrBlocked = /心率.{0,10}(?:上不去|推不上去|偏低|14[0-6])/.test(userMessage);
  const highHrSpiked =
    /心率.{0,10}(?:飙|炸|16[0-9]|降不下来)/.test(userMessage) ||
    Boolean(todayRide && (todayRide.decouplingPct ?? 0) >= 6.0);

  // Branch 1: Chronic Iron / Micronutrient Deficit (TSB recovered/positive + chronic HR elevation + zero red meat)
  if (nutrSignals.ironDeficiencyWatch && dossier.baselines.tsb >= -4 && /最近|两周|一直|老犯困|持续/.test(userMessage)) {
    return {
      triggered: true,
      primaryCause: 'chronic_iron_micronutrient',
      verdictDirectiveZh: `【六维排障锁定头号真凶：慢性隐性缺铁/微量元素亏空】当前真实 TSB ${dossier.baselines.tsb >= 0 ? '+' : ''}${dossier.baselines.tsb}（绝非短期训练过劳，严禁把 TSB 写错成负数！），但近 14 天同样 ${dossier.baselines.z2BaselineWatts ?? '~'}W 有氧心率持续高出上月常态 +${dossier.baselines.chronicHrShiftBpm ?? 6} bpm，叠加近期饮食连续零红肉且伴随咖啡/浓茶阻铁。直接给出：排除短期没休息好 → 点明缺铁/铁蛋白风险 + 瘦牛肉/鸭血/猪肝配维C + 错开咖啡浓茶 1–2h + 本周先降轻松有氧 + 必要时体检查血清铁蛋白与维D。`,
    };
  }

  // Branch 2: Sleep Debt + Indoor Heat/Sodium Drift (High HR + decoupling + sleep debt + carbs ALREADY sufficient!)
  if (highHrSpiked && (dossier.chrono.sleepDebtHours >= 1.0 || nutrSignals.sodiumHeatRisk)) {
    return {
      triggered: true,
      primaryCause: 'sleep_heat_sodium_drift',
      verdictDirectiveZh: `【六维排障锁定头号真凶：睡眠欠账叠加室内散热与掉钠脱水】昨晚仅睡 ${dossier.chrono.lastNightSleepHours ?? '偏少'}h（低于常态 ${dossier.chrono.habitualSleepHours}h 达 ${dossier.chrono.sleepDebtHours}h，今早 RHR ${dossier.baselines.rhrLatest ?? '偏高'} / HRV 降 ${dossier.baselines.hrvDropPct ?? ''}%）+ 室内台子高盐汗排钠导致血浆容量下降、解耦飙到 ${todayRide?.decouplingPct ?? '>8'}%。${
        nutrSignals.todayCarbsSufficient ? '⚠️ 注意：该车手今日已吃够碳水，严禁再无脑催他“补足碳水”！' : ''
      }核心动作：今晚优先早睡 + 喝 500ml 含钠电解质水/淡盐水；下次台子风扇开最大、水壶兑 500–800mg/h 钠。`,
    };
  }

  // Branch 3: Lower-body Strength DOMS (check objective logged strength BEFORE unlogged nutrition assumptions!)
  const recentLegStrength = (strengthActivities || []).find(
    (s) => s.focus !== 'upper_core' && daysBetween(s.date, todayYmd) >= 0 && daysBetween(s.date, todayYmd) <= 2
  );
  if (
    !lowHrBlocked &&
    !nutrSignals.glycogenDepletionLikely &&
    (recentLegStrength || brain?.activeStates?.lower_body_doms || /深蹲|分腿蹲|练腿|撸铁/.test(userMessage))
  ) {
    return {
      triggered: true,
      primaryCause: 'strength_doms',
      verdictDirectiveZh:
        '【六维排障锁定：下肢力量离心 DOMS（外周肌纤维酸痛 ≠ 心肺过劳）】撤下高强度间歇顺延，今天改为 35–45 分钟高踏频（≥90rpm）Z1 轻阻促血排酸骑。',
    };
  }

  // Branch 4: Glycogen Depletion (ONLY when low-HR power ceiling is reported OR actually logged low-carb meals confirm it!)
  if (lowHrBlocked || nutrSignals.glycogenDepletionLikely) {
    const recentBigRide = activities.find((a) => {
      const d = daysBetween(a.date, todayYmd);
      return d >= 1 && d <= 2 && a.workKj >= 1500;
    });
    const evidenceClause =
      nutrSignals.glycogenEvidenceZh ||
      (recentBigRide
        ? `前两天「${recentBigRide.name}」刚消耗 ${Math.round(recentBigRide.workKj)} kJ，结合心率推不上去的特征，高度指向腿部肌糖原尚未回填满（注意：用户未完整记餐，切勿编造“你今天只吃了 0g 碳水”，而是询问/提醒主食碳水回填）。`
        : '结合心率推不上去而晨起体征正常的特征，优先排查腿部肌糖原储备不足（用户未记餐时切勿编造具体已吃克数）。');
    return {
      triggered: true,
      primaryCause: 'glycogen_depletion',
      verdictDirectiveZh: `【六维排障锁定头号真凶：外周肌糖原枯竭（腿里没油）】核心铁证：今早 HRV ${dossier.baselines.hrvLatest ?? '正常'}/RHR ${dossier.baselines.rhrLatest ?? '正常'}/睡眠 ${dossier.chrono.lastNightSleepHours ?? '正常'}h 全正常，但踩瓦时心率死活推不上去（心肺想干活、肌肉糖原不足）！${evidenceClause}严禁罗列 1-2-3-4 万金油清单！立刻叫停别勉强撑完，建议晚餐补足 100–130g 易消化快碳（约 2 碗熟米饭，或 1.5 碗米饭配 1 根香蕉）+ 30g 蛋白，把阈值课顺延 1–2 天满油再打。`,
    };
  }

  // Branch 5: Objective Wellness / Consecutive Multi-Day Load Fatigue (for riders who don't log meals!)
  const hasObjectiveFatigue =
    dossier.baselines.consecutiveRhrRiseDays >= 2 ||
    (dossier.baselines.hrvDropPct !== null && dossier.baselines.hrvDropPct >= 10) ||
    dossier.baselines.recent3dTss >= Math.max(240, Math.round(dossier.baselines.ctl * 3.1));
  if (hasObjectiveFatigue) {
    return {
      triggered: true,
      primaryCause: 'acute_load',
      verdictDirectiveZh: `【六维排障锁定：近期连续训练负荷与恢复体征报警】近 3 天累计 ${dossier.baselines.recent3dTss} TSS${
        dossier.baselines.wellnessTrajectoryZh ? `，${dossier.baselines.wellnessTrajectoryZh}` : ''
      }——属于实打实的训练累积疲劳而非偷懒！请直接拿他的近 3 天 TSS 与 HRV/静息心率轨迹说话，果断把今天的高强度或长课降为完全休息或 ≤50m 极轻 Z1 排酸，严禁在用户未记饮食时无端归咎于“没吃饭”。`,
    };
  }

  if (recentLegStrength || brain?.activeStates?.lower_body_doms || /深蹲|分腿蹲|练腿|撸铁/.test(userMessage)) {
    return {
      triggered: true,
      primaryCause: 'strength_doms',
      verdictDirectiveZh:
        '【六维排障锁定：下肢力量离心 DOMS（外周肌纤维酸痛 ≠ 心肺过劳）】撤下高强度间歇顺延，今天改为 35–45 分钟高踏频（≥90rpm）Z1 轻阻促血排酸骑。',
    };
  }

  return { triggered: true, primaryCause: 'acute_load', verdictDirectiveZh: null };
}

/**
 * Biomechanics & Injury Early-Warning Analyzer for Single-Ride Review and Chat.
 */
export function analyzeRideBiomechanics(params: {
  activity: ActivityRecord;
  dossier: AthleteDossier;
  brain?: CoachBrainState | null;
  legacyMemory?: CoachMemoryProfile | null;
}): RideBiomechanicsAlert {
  const { activity: a, dossier } = params;
  const blocksWithCad = (a.workBlocks || []).filter(
    (b) => typeof b.avgCadence === 'number' && b.avgCadence >= 45 && b.durationSec >= 180
  );
  let cadenceDropRpm: number | null = null;
  let cadenceFromTo: [number, number] | null = null;
  if (blocksWithCad.length >= 2) {
    const firstCad = Math.round(blocksWithCad[0].avgCadence as number);
    const lastCad = Math.round(blocksWithCad[blocksWithCad.length - 1].avgCadence as number);
    cadenceDropRpm = firstCad - lastCad;
    cadenceFromTo = [firstCad, lastCad];
  }
  const cadenceCollapseFlag = cadenceDropRpm !== null && cadenceDropRpm >= 8;

  const lr = typeof a.avgLrBalance === 'number' && a.avgLrBalance >= 25 && a.avgLrBalance <= 75 ? a.avgLrBalance : null;
  const lrAlertKind: RideBiomechanicsAlert['lrAlertKind'] =
    lr !== null ? (lr < 46 ? 'unloading' : lr > 53 ? 'overload' : null) : null;

  const partsZh: string[] = [];
  const partsEn: string[] = [];
  if (cadenceCollapseFlag && cadenceFromTo) {
    partsZh.push(
      `组间踏频从 ${cadenceFromTo[0]}rpm 掉到 ${cadenceFromTo[1]}rpm（降 ${cadenceDropRpm}rpm，说明后程腿乏力开始挂重齿比费力蹬踏，早于功率暴露肌肉疲劳）`
    );
    partsEn.push(
      `Cadence collapsed from ${cadenceFromTo[0]} to ${cadenceFromTo[1]} rpm (-${cadenceDropRpm} rpm late grinding signal)`
    );
  }
  if (lrAlertKind && lr !== null) {
    const kneeCtxZh = dossier.biomechanics.hasKneeHistory ? '（结合你的右膝髌股痛旧伤史，属高危保护信号！）' : '';
    const kneeCtxEn = dossier.biomechanics.hasKneeHistory ? ' (high-priority alert given your knee pain history!)' : '';
    partsZh.push(
      lrAlertKind === 'unloading'
        ? `左右腿平衡 L/R 掉至 ${lr}%（右腿明显卸载代偿，常态 ~50%）${kneeCtxZh}，必须提醒次日降阻高踏频 ≥90rpm 护膝、暂禁大重量与摇车`
        : `左右腿平衡 L/R 升至 ${lr}%（右腿代偿超载预警 >53%）${kneeCtxZh}，必须提醒减负观察膝盖`
    );
    partsEn.push(
      lrAlertKind === 'unloading'
        ? `L/R balance dropped to ${lr}% (right-leg unloading vs ~50% norm)${kneeCtxEn} — enforce ≥90rpm low-torque knee protection`
        : `L/R balance spiked to ${lr}% (early overload >53%)${kneeCtxEn} — back off torque and monitor knee`
    );
  }

  return {
    cadenceDropRpm,
    cadenceFromTo,
    cadenceCollapseFlag,
    lrBalancePct: lr,
    lrAlertKind,
    directiveZh: partsZh.length > 0 ? `【生物力学与护膝硬警报】${partsZh.join('；')}` : null,
    directiveEn: partsEn.length > 0 ? `[Biomechanics & Knee Alert] ${partsEn.join('; ')}` : null,
  };
}
