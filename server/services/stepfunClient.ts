/**
 * Domestic LLM adapter for StepFun (阶跃星辰 https://api.stepfun.com/v1).
 *
 * Design rules:
 * - Deterministic training engines produce all power targets, CP windows, percentiles, and kJ math.
 * - StepFun LLM synthesizes natural Chinese coaching briefings, limiter prescriptions, and ride takeaways.
 * - Reasoning models (step-5 / step-3.7-flash) require generous max_tokens (>= 2400) so
 *   reasoning_content never starves final content output.
 * - Never sends raw Strava streams to any LLM endpoint.
 */
import { getServerConfig } from '../config/env.ts';
import { fallbackParseChineseMeal } from '../engines/nutrition.ts';
import { buildLast30DaysAudit, formatAudit30dForPrompt } from '../engines/trainingAudit.ts';
import type {
  ActivityRecord,
  DailyNutritionDashboard,
  FoodItemEstimate,
  HexagonReport,
  MealSlot,
  PlanChatMessage,
  RacePlanInput,
  RaceType,
  TrainingAudit30d,
  TrainingPlan,
} from '../../src/types.ts';

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string;
      reasoning_content?: string;
    };
  }>;
}

export async function callStepFunChat(params: {
  system: string;
  user: string;
  model?: string;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<{ text: string; model: string; live: boolean }> {
  const cfg = getServerConfig();
  const model = params.model || cfg.stepfunModel;

  if (!cfg.stepfunApiKey) {
    return { text: '', model: 'fallback-rule', live: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 30000);

  try {
    const resp = await fetch(`${cfg.stepfunBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.stepfunApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: params.system },
          { role: 'user', content: params.user },
        ],
        max_tokens: params.maxTokens ?? 3200,
        temperature: 0.4,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      return { text: '', model: 'fallback-rule', live: false };
    }
    const json = (await resp.json()) as ChatCompletionResponse;
    const content = (json.choices?.[0]?.message?.content || '').trim();
    if (!content) {
      return { text: '', model: 'fallback-rule', live: false };
    }
    return { text: content, model, live: true };
  } catch {
    return { text: '', model: 'fallback-rule', live: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateRaceCoachBrief(
  plan: TrainingPlan,
  audit30d?: TrainingAudit30d
): Promise<{ text: string; model: string; live: boolean }> {
  const phaseSummary = plan.phases
    .map((p) => `${p.label}(${p.weeks}周)：${p.focus}`)
    .join('；');
  const longDays = plan.days.filter((d) => d.nutrition.longRideRuleApplied).length;
  const matchedLibraryNames = plan.days
    .filter((d) => d.workout && d.workout.source !== 'CyclingHub AI')
    .slice(0, 6)
    .map((d) => `${d.date}「${d.workout!.name}」(${Math.round(d.workout!.duration_seconds / 60)}m)`)
    .join('、');

  const userPrompt = [
    `目标赛事：${plan.input.raceName}（${plan.input.raceDate}），距离 ${plan.input.distanceKm} km，爬升 ${plan.input.elevationM} m。`,
    `车手基础：FTP ${plan.input.ftp}W，体重 ${plan.input.weightKg}kg（${(plan.input.ftp / plan.input.weightKg).toFixed(2)} W/kg），每周可用 ${plan.input.weeklyHours} 小时，周末高强度团练：${plan.input.weekendHardRide ? '是（替换不叠加）' : '否'}。`,
    audit30d ? formatAudit30dForPrompt(audit30d) : '',
    `周期划分（共 ${plan.totalWeeks} 周）：${phaseSummary}。`,
    plan.input.coachNotes ? `用户在对话中明确的个人诉求与约束：${plan.input.coachNotes}` : '',
    matchedLibraryNames ? `已优先从 CyclingHub 950+ 精选课表库匹配的代表课表：${matchedLibraryNames}。` : '',
    `包含 ≥3h 长骑营养日：${longDays} 天。`,
    plan.dynamicAdjustmentAlert ? `近期外骑动态提醒：${plan.dynamicAdjustmentAlert.suggestedAction}` : '',
    '请先结合用户近 30 天的真实骑量、负荷趋势与强度底盘，再用 3 条简明中文要点（总共 200–280 字）给出：1) 基于近 30 天底盘的周期发力点（明确衔接用户现有周均骑量与强弱项，优先结合上面已匹配出的具体课程名称，并正面回应用户提出的个人诉求/约束）；2) 周末团练/长骑与周中质量课的恢复平衡原则；3) 比赛周补给与配速纪律。语气专业克制，不要编造未提供的数据。',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system:
      '你是 CyclingHub 资深功率训练学骑行教练，遵循连续时间窗分析、两质量刺激不叠加、长骑按实做功 kJ 补给原则。回答精炼、专业、直接可执行。',
    user: userPrompt,
  });

  if (res.live && res.text) return res;

  // Deterministic high-quality fallback
  return {
    text: `1) 核心发力点：${plan.input.raceName}（${plan.input.distanceKm}km / ${plan.input.elevationM}m）优先围绕 ${plan.phases.map((p) => p.label).join('→')} 递进，重点打磨可持续阈值与后程抗衰减。\n2) 负荷纪律：每周严格保持最多 2 次质量刺激，若周末外骑/团练出现明显高强度做功块，请直接替换而非叠加周中质量课。\n3) 补给与减量：≥3 小时耐力日按实做功 kJ 补足热量，训练中提前适应 60–90g/h 碳水；赛前 7 天减量保锋，保留短激活即可。`,
    model: 'rule-coach-fallback',
    live: false,
  };
}

export async function generateHexagonCoachAdvice(report: HexagonReport): Promise<{ text: string; model: string; live: boolean }> {
  const dimLines = report.dimensions
    .map((d) => `${d.shortLabel}: ${d.rawValue}${d.rawUnit} (超越 ${d.percentile}%)`)
    .join('；');

  const res = await callStepFunChat({
    system:
      '你是 CyclingHub 功率训练学教练。基于给定 6 维能力结果给出 100–140 字的中文诊断与未来 4 周训练优先级建议，严禁编造数据。',
    user: `骑手画像：${report.riderType}（综合超越 ${report.cohortLabel} ${report.overallPercentile}%）。六维：${dimLines}。优势项：${report.strength.label}；第一短板：${report.limiter.label}。请给出一句优势肯定 + 两句可落地的补短板课表策略。`,
  });

  if (res.live && res.text) return res;

  return {
    text: `你的 ${report.strength.label} 是显著优势（超越 ${report.strength.percentile}%），赋予你「${report.riderType}」特质；当前第一短板为「${report.limiter.label}」（${report.limiter.percentile}%）。建议未来 4 周每周安排 1 节对应标签专项课表（点击下方“一键去练”直达），并搭配 1 节长有氧稳住底座。`,
    model: 'rule-coach-fallback',
    live: false,
  };
}

export async function generateRiduckOneLiner(summary: {
  name: string;
  npWatts: number;
  intensityFactor: number;
  tss: number;
  workKj: number;
  stimulusClass: string;
  blockSummary: string;
}): Promise<{ text: string; model: string; live: boolean }> {
  const res = await callStepFunChat({
    system: '你是专业骑行教练，写一句不超过 28 字的中文骑行点评，简洁有质感，不带引号和表情。',
    user: `骑行「${summary.name}」：NP ${summary.npWatts}W，IF ${summary.intensityFactor}，TSS ${summary.tss}，做功 ${summary.workKj}kJ，刺激类型 ${summary.stimulusClass}，做功块 ${summary.blockSummary || '匀速耐力'}。`,
    maxTokens: 2400,
    timeoutMs: 20000,
  });

  if (res.live && res.text) return res;
  return {
    text: summary.intensityFactor >= 0.85 ? '高质量做功到位，注意碳水补库与次日轻松排酸。' : '稳态有氧节奏扎实，持续积累耐力底座。',
    model: 'rule-coach-fallback',
    live: false,
  };
}

const SLOT_ZH: Record<MealSlot, string> = {
  breakfast: '早餐',
  lunch: '午餐',
  dinner: '晚餐',
  ride_fuel: '骑行中补给',
  snack: '加餐/夜宵',
};

/**
 * Parse free-form Chinese meal description into structured food items & macros using StepFun AI,
 * with a deterministic Chinese cycling-food fallback so logging NEVER fails.
 */
export async function parseMealWithAi(
  rawText: string,
  slot: MealSlot
): Promise<{ items: FoodItemEstimate[]; aiNote: string }> {
  const res = await callStepFunChat({
    system:
      '你是精准的中国营养成分估算师（熟悉中餐、外卖、便利店及骑行运动补给）。只输出严格合法的 JSON 对象，不要输出任何额外解释或 markdown 代码块。格式：{"items":[{"name":"食物名","portion":"份量","kcal":整数,"carbG":整数,"proteinG":整数,"fatG":整数}],"note":"一句不超过22字的简短饮食评价"}。估算务必贴近中国常见份量（如1碗熟米饭约230kcal/50g碳水，1条能量胶约100kcal/25g碳水，1个水煮蛋约78kcal/6g蛋白）。',
    user: `餐次：${SLOT_ZH[slot]}\n用户记录：${rawText.trim()}`,
    maxTokens: 2800,
    timeoutMs: 24000,
  });

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
          const items: FoodItemEstimate[] = parsed.items
            .map((x: any) => ({
              name: String(x.name || '食物').slice(0, 24),
              portion: String(x.portion || '1份').slice(0, 18),
              kcal: Math.max(0, Math.round(Number(x.kcal) || 0)),
              carbG: Math.max(0, Math.round(Number(x.carbG) || 0)),
              proteinG: Math.max(0, Math.round(Number(x.proteinG) || 0)),
              fatG: Math.max(0, Math.round(Number(x.fatG) || 0)),
              source: 'ai' as const,
            }))
            .filter((x: FoodItemEstimate) => x.kcal > 0 || x.carbG > 0 || x.proteinG > 0);
          if (items.length > 0) {
            return {
              items,
              aiNote: typeof parsed.note === 'string' ? parsed.note.trim().slice(0, 48) : '',
            };
          }
        }
      }
    } catch {
      // fall through to deterministic parser
    }
  }

  const fallbackItems = fallbackParseChineseMeal(rawText);
  return {
    items: fallbackItems,
    aiNote: '已按常见中餐与运动补给标准完成估算',
  };
}

/**
 * Flexible AI nutrition coach combining today's ride expenditure, goal (fat_loss / maintain / performance),
 * eaten macros, remaining budget, and optional user question.
 */
export async function generateNutritionAiAdvice(params: {
  dashboard: DailyNutritionDashboard;
  weightKg: number;
  ftp: number;
  question?: string;
}): Promise<{ text: string }> {
  const { dashboard, weightKg, ftp, question } = params;
  const b = dashboard.budget;
  const mealLines =
    dashboard.meals.length > 0
      ? dashboard.meals
          .map(
            (m) =>
              `${SLOT_ZH[m.slot]}：${m.rawText}（${m.totalKcal} kcal，碳水 ${m.carbG}g / 蛋白 ${m.proteinG}g / 脂肪 ${m.fatG}g）`
          )
          .join('\n')
      : '今日暂未记录饮食';

  const userPrompt = [
    `日期：${dashboard.date}｜用户体重 ${weightKg}kg，FTP ${ftp}W`,
    `当前营养目标：${b.goalLabel}（每日热量调节 ${b.deltaKcal > 0 ? `+${b.deltaKcal}` : b.deltaKcal} kcal，策略：${b.deficitExplanation}）`,
    `今日消耗：${b.dayTypeLabel}，日常估算 ${b.nonTrainingMidKcal} kcal + 骑行做功 ${b.trainingKj} kJ（${b.workSource}）`,
    `今日目标预算：${b.targetKcal} kcal（碳水 ${b.carbTargetG}g / 蛋白 ${b.proteinTargetG}g / 脂肪 ${b.fatTargetG}g）`,
    `今日已吃：${dashboard.consumed.kcal} kcal（碳水 ${dashboard.consumed.carbG}g / 蛋白 ${dashboard.consumed.proteinG}g / 脂肪 ${dashboard.consumed.fatG}g）`,
    `今日剩余：热量 ${dashboard.remaining.kcal} kcal，碳水 ${dashboard.remaining.carbG}g，蛋白 ${dashboard.remaining.proteinG}g，脂肪 ${dashboard.remaining.fatG}g`,
    `已记录餐食：\n${mealLines}`,
    question?.trim()
      ? `用户特别提问：${question.trim()}`
      : '请结合今日骑行消耗与目标，用 3 条简明中文要点（160–240 字）回答：1) 目前热量与碳蛋脂缺口/进度评价；2) 接下来下一顿具体怎么吃（给落地的中餐/日常食物搭配与份量）；3) 结合减脂或训练恢复给出一条灵活建议。',
  ].join('\n');

  const res = await callStepFunChat({
    system:
      '你是 CyclingHub 资深运动营养师与骑行私教。熟悉骑行减脂期「骑中补足碳水、骑外控缺口、保蛋白护脂肪」原则与长骑按实做功 kJ 补给逻辑。回答专业、温暖、接地气、直接可执行，不提及任何底层模型或厂商名，不编造未提供的数据。',
    user: userPrompt,
    maxTokens: 3200,
    timeoutMs: 30000,
  });

  if (res.live && res.text) return { text: res.text };

  // Clean deterministic coaching fallback
  const remKcal = dashboard.remaining.kcal;
  const remP = dashboard.remaining.proteinG;
  const remC = dashboard.remaining.carbG;
  const statusLine =
    remKcal >= 0
      ? `1) 当前进度：今日已摄入 ${dashboard.consumed.kcal} kcal，距离「${b.goalLabel}」目标（${b.targetKcal} kcal）还剩 ${remKcal} kcal，其中碳水余 ${remC}g、蛋白余 ${remP}g。`
      : `1) 当前进度：今日已摄入 ${dashboard.consumed.kcal} kcal，略高于目标 ${Math.abs(remKcal)} kcal；单日小幅波动无需焦虑，明天在非训练时段微调回平衡即可。`;
  const nextMeal =
    remKcal >= 250
      ? `2) 下一顿建议：优先补足 ${Math.max(20, Math.min(45, remP))}g 优质蛋白（如 150g 瘦牛肉/鸡胸/清蒸鱼）+ ${Math.max(30, Math.min(80, remC))}g 主食碳水（约 1 小碗杂粮饭或红薯）+ 充足绿叶菜。`
      : `2) 下一顿建议：今日热量空间较紧，若仍有饥饿感优先选无糖酸奶、水煮蛋或清汤蔬菜，避免高油夜宵。`;
  const tip = `3) 训练与恢复上下文：${b.rideFuelTip}`;
  return { text: `${statusLine}\n${nextMeal}\n${tip}` };
}

/**
 * Single-ride deep coaching review powered by StepFun step-5.
 * Strictly sends only personal aggregated ride summary metrics & detected work-blocks
 * (NEVER sends raw 1Hz stream arrays).
 */
export async function generateSingleRideAiReview(params: {
  activity: ActivityRecord;
  ftp: number;
  weightKg: number;
  recent7dTss?: number;
}): Promise<{ text: string; model: string; live: boolean }> {
  const { activity: a, ftp, weightKg, recent7dTss } = params;
  const safeFtp = Math.max(80, ftp || 200);
  const safeW = Math.max(40, weightKg || 60);
  const vi = a.avgWatts > 0 && a.npWatts > 0 ? (a.npWatts / a.avgWatts).toFixed(2) : null;
  const ef = a.avgHr && a.avgHr > 60 && a.npWatts > 0 ? (a.npWatts / a.avgHr).toFixed(2) : null;

  const cpKeys: Array<[string, string]> = [
    ['15', '15s'],
    ['60', '1m'],
    ['300', '5m'],
    ['1200', '20m'],
    ['3600', '60m'],
  ];
  const cpLines = cpKeys
    .map(([k, label]) => {
      const hit = a.cpWindows?.[k];
      return hit ? `${label} ${Math.round(hit.watts)}W (${(hit.watts / safeW).toFixed(2)}W/kg)` : null;
    })
    .filter(Boolean)
    .join(' / ');

  const blockLines =
    a.workBlocks.length > 0
      ? a.workBlocks
          .slice(0, 6)
          .map(
            (b, i) =>
              `${i + 1}. [${b.placement === 'fresh' ? '前程' : b.placement === 'mid' ? '中程' : '后程'}] ${b.kind} ${Math.round(b.durationSec / 60)}m @ ${Math.round(b.avgWatts)}W (${Math.round(b.pctFtp ?? 0)}%FTP${b.avgHr ? `, HR ${Math.round(b.avgHr)}` : ''}${b.elevationGainM && b.elevationGainM >= 15 ? `, +${Math.round(b.elevationGainM)}m` : ''})`
          )
          .join('\n')
      : '未检测到显著高强度做功块（以稳态有氧或无功率记录为主）';

  const zoneSummary = a.zoneSeconds
    ? Object.entries(a.zoneSeconds)
        .filter(([, sec]) => sec >= 60)
        .map(([z, sec]) => `${z} ${Math.round(sec / 60)}m`)
        .join(' · ')
    : '';

  const userPrompt = [
    `骑行名称：${a.name}（${a.date}，${a.sportType === 'VirtualRide' ? '室内骑行台' : '室外骑行'}）`,
    `车手参数：FTP ${safeFtp}W，体重 ${safeW}kg（${(safeFtp / safeW).toFixed(2)} W/kg）${recent7dTss ? `，近7天累计 TSS 约 ${recent7dTss}` : ''}`,
    `核心指标：时长 ${Math.round(a.movingSec / 60)} 分钟，距离 ${a.distanceKm} km，爬升 ${a.elevationM} m，真实做功 ${a.workKj} kJ`,
    a.npWatts > 0
      ? `功率与负荷：均功 ${Math.round(a.avgWatts)}W / NP ${Math.round(a.npWatts)}W${vi ? ` (VI ${vi})` : ''}，IF ${a.intensityFactor.toFixed(2)}，TSS ${Math.round(a.tss)}${a.avgHr ? `，均心率 ${a.avgHr}bpm` : ''}${ef ? `，效率因子 EF ${ef}` : ''}${a.decouplingPct !== null && a.decouplingPct !== undefined ? `，后半程功率心率解耦 ${a.decouplingPct}%` : ''}`
      : `心率与负荷：无功率计数据${a.avgHr ? `，均心率 ${a.avgHr}bpm` : ''}`,
    cpLines ? `本场连续时间窗峰值：${cpLines}` : '',
    zoneSummary ? `功率区间分布：${zoneSummary}` : '',
    `识别到的有效做功块：\n${blockLines}`,
    '请以专业功率训练学骑行教练身份，用 3 条清晰中文要点（总字数 200–280 字）复盘本场骑行：',
    '1) 训练刺激定性：结合做功块、IF/TSS/VI，准确判定本场到底练到了什么能量系统、是否算有效质量刺激；',
    '2) 表现亮点与隐患：点评配速稳定性、爬坡/间歇执行、有氧解耦（若有）或后程抗衰减表现；',
    '3) 恢复与下一步：给出未来 24–48h 恢复时长、课后补碳/热量建议以及下一节最适合衔接什么类型的课表。',
    '要求：严谨克制、不编造未给出的数据、不提及任何底层模型或厂商名。',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system:
      '你是 CyclingHub 资深功率训练学骑行教练，遵循连续时间窗分析、室外真实做功块识别、两质量刺激不叠加与按实做功 kJ 补给原则。回答直击重点、清晰可执行。',
    user: userPrompt,
    maxTokens: 3200,
    timeoutMs: 30000,
  });

  if (res.live && res.text) return res;

  // Clean deterministic coaching fallback
  const qualityVerdict = a.countsAsQuality
    ? `本场属于有效质量刺激（TSS ${Math.round(a.tss)}，IF ${a.intensityFactor.toFixed(2)}），识别到 ${a.workBlocks.length} 个核心做功块，建议替换本周同类型质量课而非额外叠加。`
    : `本场以有氧耐力/恢复刺激为主（时长 ${Math.round(a.movingSec / 60)} 分钟，做功 ${a.workKj} kJ），整体负荷可控，有助于稳固基础代谢与恢复循环。`;
  const pacingNote =
    a.decouplingPct !== null && a.decouplingPct !== undefined
      ? Math.abs(a.decouplingPct) <= 5
        ? `后半程功率心率解耦仅 ${a.decouplingPct}%，说明当前强度下有氧底座扎实、补水与配速控制到位。`
        : `后半程功率心率解耦达 ${a.decouplingPct}%，提示中后程疲劳累积或碳水/电解质补给略滞后，下次长骑注意前 2 小时就按 60–75g/h 提前补碳。`
      : vi && Number(vi) > 1.12
        ? `本场变异指数 VI 达到 ${vi}，功率波动较明显，偏向团练/变速拉扯节奏，实际肌糖原消耗高于平均功率表象。`
        : `本场输出节奏相对平稳，能较好地完成目标有氧积累。`;
  const nextStep =
    a.tss >= 120 || a.countsAsQuality
      ? `未来 24–36 小时建议以轻松恢复骑（Z1–Z2 45–60 分钟）或休息为主，今日结合 ${a.workKj} kJ 做功补足优质碳水与 1.8g/kg 蛋白质。`
      : `恢复代价较低，明天可正常衔接一节甜区（Sweet Spot）或阈值质量课。`;

  return {
    text: `1) 刺激定性：${qualityVerdict}\n2) 亮点与观察：${pacingNote}\n3) 恢复与衔接：${nextStep}`,
    model: 'rule-coach-fallback',
    live: false,
  };
}

/**
 * Multi-turn conversational intake for AI Race Training Plan generation.
 * Understands rider goals, schedule constraints, travel/injury notes, indoor/outdoor habits,
 * and returns both a coaching response AND structured parameter updates for the plan builder.
 */
export async function chatForRacePlanIntake(params: {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  currentInput: Partial<RacePlanInput>;
  ftp: number;
  weightKg: number;
  recentActivities: ActivityRecord[];
  activePlan?: TrainingPlan | null;
}): Promise<{
  reply: string;
  extractedPatch: Partial<RacePlanInput>;
  patchSummary: string[];
  readyToGenerate: boolean;
}> {
  const todayChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = todayChina.toISOString().slice(0, 10);
  const weekdayZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][todayChina.getUTCDay()];

  const audit30d = buildLast30DaysAudit(params.recentActivities, params.ftp, params.weightKg);
  const auditPromptText = formatAudit30dForPrompt(audit30d);

  const historyLines = params.messages
    .slice(-10)
    .map((m) => `${m.role === 'user' ? '车手' : 'AI教练'}：${m.content.trim()}`)
    .join('\n');

  const systemPrompt = [
    '你是 CyclingHub 的资深功率训练学 AI 骑行教练，必须先基于车手【近 30 天真实训练审计】分析其近一个月的周均时长、4 周负荷趋势、质量刺激密度、最长单骑、连续窗 CP 峰值与有氧解耦，再结合对话里的目标与生活约束给出专业、量身定制的建议。',
    '输出必须是严格合法的 JSON 对象（不要输出 markdown 代码块或额外解释），格式如下：',
    '{',
    '  "reply": "给车手的自然中文回复（120-260字）：1) 必须先明确引用并分析车手近 30 天真实训练底盘（如周均时长、近4周趋势、质量刺激次数、最长单骑或解耦情况），判断其当前体能/疲劳状态以及目标骑量是否过激；2) 若关键需求（目标赛事/日期、每周可用时间、伤病/出差/团练限制）还不全，温和追问1-2个最关键问题；3) 若信息已足够，给出结合近30天底盘的排课建议并提示可点「按以上沟通生成备赛计划」",',
    '  "extractedPatch": {',
    '    "raceName": "仅当用户提到具体赛事/路线/目标名称时填写",',
    '    "raceDate": "YYYY-MM-DD，仅当用户提到具体日期或几个月/几周后时基于今天精确推算",',
    '    "raceType": "climb | gran_fondo | lake_endurance | criterium，仅当可判断时填写",',
    '    "distanceKm": 数字（可选）,',
    '    "elevationM": 数字（可选）,',
    '    "weeklyHours": 数字 3-25（可选；若用户未明确写小时数但让你按近30天底盘定，可温和上浮 10-15% 给出合理建议）,',
    '    "availableDays": [1到7的整数数组，1=周一..7=周日，仅当用户明确了可练/不可练星期时填写],',
    '    "strengthDays": [1到7整数数组，仅当用户提到力量训练日时填写],',
    '    "weekendHardRide": true或false（仅当用户明确提到周末团练/外骑拉扯与否时填写）,',
    '    "coachNotes": "把用户到目前为止提到的所有特殊需求/限制合并成一句精炼中文备忘（如：工作日最多60m骑行台、下周三四出差、左膝不适避免低踏频站摇、兼顾减脂）"',
    '  },',
    '  "patchSummary": ["用简短词条列出本轮新识别/更新的参数，如：每周 8 小时、目标爬坡赛、已结合近30天底盘"],',
    '  "readyToGenerate": true或false（当已有明确目标方向/日期和大致每周时长或可练日时设为 true）',
    '}',
    '严禁编造近 30 天审计里不存在的骑行数据；严禁提及任何底层模型或厂商名；只修改用户实际提到或同意调整的字段。',
  ].join('\n');

  const userPrompt = [
    `今天日期：${todayYmd}（${weekdayZh}）`,
    `车手基础：FTP ${params.ftp}W，体重 ${params.weightKg}kg（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）`,
    auditPromptText,
    `当前表单草稿：${JSON.stringify({
      raceName: params.currentInput.raceName,
      raceDate: params.currentInput.raceDate,
      raceType: params.currentInput.raceType,
      distanceKm: params.currentInput.distanceKm,
      elevationM: params.currentInput.elevationM,
      weeklyHours: params.currentInput.weeklyHours,
      availableDays: params.currentInput.availableDays,
      strengthDays: params.currentInput.strengthDays,
      weekendHardRide: params.currentInput.weekendHardRide,
      coachNotes: params.currentInput.coachNotes,
    })}`,
    params.activePlan ? `当前已有计划：${params.activePlan.input.raceName}（${params.activePlan.totalWeeks}周）` : '',
    `对话记录：\n${historyLines}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 3200,
    timeoutMs: 30000,
  });

  const validTypes: RaceType[] = ['climb', 'gran_fondo', 'lake_endurance', 'criterium'];

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        const rawPatch = parsed.extractedPatch && typeof parsed.extractedPatch === 'object' ? parsed.extractedPatch : {};
        const patch: Partial<RacePlanInput> = {};
        if (typeof rawPatch.raceName === 'string' && rawPatch.raceName.trim()) {
          patch.raceName = rawPatch.raceName.trim().slice(0, 40);
        }
        if (typeof rawPatch.raceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawPatch.raceDate.trim())) {
          patch.raceDate = rawPatch.raceDate.trim();
        }
        if (validTypes.includes(rawPatch.raceType)) {
          patch.raceType = rawPatch.raceType;
        }
        if (typeof rawPatch.distanceKm === 'number' && rawPatch.distanceKm >= 5 && rawPatch.distanceKm <= 600) {
          patch.distanceKm = Math.round(rawPatch.distanceKm);
        }
        if (typeof rawPatch.elevationM === 'number' && rawPatch.elevationM >= 0 && rawPatch.elevationM <= 10000) {
          patch.elevationM = Math.round(rawPatch.elevationM);
        }
        if (typeof rawPatch.weeklyHours === 'number' && rawPatch.weeklyHours >= 3 && rawPatch.weeklyHours <= 25) {
          patch.weeklyHours = Math.round(rawPatch.weeklyHours * 2) / 2;
        }
        if (Array.isArray(rawPatch.availableDays)) {
          const days = Array.from(
            new Set(rawPatch.availableDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
          ).sort((a, b) => a - b) as number[];
          if (days.length >= 2) patch.availableDays = days;
        }
        if (Array.isArray(rawPatch.strengthDays)) {
          patch.strengthDays = Array.from(
            new Set(rawPatch.strengthDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
          ).sort((a, b) => a - b) as number[];
        }
        if (typeof rawPatch.weekendHardRide === 'boolean') {
          patch.weekendHardRide = rawPatch.weekendHardRide;
        }
        if (typeof rawPatch.coachNotes === 'string' && rawPatch.coachNotes.trim()) {
          patch.coachNotes = rawPatch.coachNotes.trim().slice(0, 260);
        }

        const patchSummary = Array.isArray(parsed.patchSummary)
          ? parsed.patchSummary.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 6)
          : [];
        const reply =
          typeof parsed.reply === 'string' && parsed.reply.trim()
            ? parsed.reply.trim()
            : '收到你的需求，我已更新右侧计划参数，确认无误后可直接生成周期备赛计划。';

        return {
          reply,
          extractedPatch: patch,
          patchSummary,
          readyToGenerate: Boolean(parsed.readyToGenerate),
        };
      }
    } catch {
      // fall through to deterministic extractor
    }
  }

  // Deterministic fallback parser so chat always extracts basic constraints gracefully
  const latestUser = [...params.messages].reverse().find((m) => m.role === 'user')?.content || '';
  const patch: Partial<RacePlanInput> = {};
  const summary: string[] = [];

  if (/爬坡|长坡|爬山|PR/i.test(latestUser)) {
    patch.raceType = 'climb';
    summary.push('爬坡赛模式');
  } else if (/格兰芬多|fondo|百公里/i.test(latestUser)) {
    patch.raceType = 'gran_fondo';
    summary.push('格兰芬多模式');
  } else if (/环湖|平路|耐力/i.test(latestUser)) {
    patch.raceType = 'lake_endurance';
    summary.push('环湖耐力模式');
  } else if (/绕圈|平路冲刺|拉扯/i.test(latestUser)) {
    patch.raceType = 'criterium';
    summary.push('城市绕圈模式');
  }

  const hMatch = latestUser.match(/每周\D{0,4}(\d+(?:\.\d+)?)\s*(?:小时|h)/i);
  if (hMatch) {
    patch.weeklyHours = Math.max(3, Math.min(25, parseFloat(hMatch[1])));
    summary.push(`每周 ${patch.weeklyHours}h`);
  }
  const kmMatch = latestUser.match(/(\d{2,3})\s*(?:km|公里)/i);
  if (kmMatch) {
    patch.distanceKm = parseInt(kmMatch[1], 10);
    summary.push(`距离 ${patch.distanceKm}km`);
  }
  const elevMatch = latestUser.match(/爬升\D{0,3}(\d{2,4})\s*(?:m|米)?/i);
  if (elevMatch) {
    patch.elevationM = parseInt(elevMatch[1], 10);
    summary.push(`爬升 ${patch.elevationM}m`);
  }
  if (/无团练|不团练|自己练|单刷/.test(latestUser)) {
    patch.weekendHardRide = false;
    summary.push('关闭周末团练替换');
  } else if (/团练|车队拉练|跟大集团/.test(latestUser)) {
    patch.weekendHardRide = true;
    summary.push('开启周末团练自动替换');
  }
  if (latestUser.trim().length >= 4) {
    const prevNotes = params.currentInput.coachNotes?.trim();
    patch.coachNotes = prevNotes ? `${prevNotes}；${latestUser.trim().slice(0, 120)}` : latestUser.trim().slice(0, 180);
    summary.push('已记入个人备忘');
  }

  return {
    reply: `收到！我已记下你的诉求${summary.length ? `（${summary.join('、')}）` : ''}并同步到右侧计划参数。如果你还有具体的目标日期、出差/休假安排或伤病偏好可以继续告诉我；信息没问题的话直接点击下方按钮就能生成完整周期计划。`,
    extractedPatch: patch,
    patchSummary: summary,
    readyToGenerate: true,
  };
}

export type { PlanChatMessage };
