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
import type {
  DailyNutritionDashboard,
  FoodItemEstimate,
  HexagonReport,
  MealSlot,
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

export async function generateRaceCoachBrief(plan: TrainingPlan): Promise<{ text: string; model: string; live: boolean }> {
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
    `周期划分（共 ${plan.totalWeeks} 周）：${phaseSummary}。`,
    matchedLibraryNames ? `已优先从 CyclingHub 950+ 精选课表库匹配的代表课表：${matchedLibraryNames}。` : '',
    `包含 ≥3h 长骑营养日：${longDays} 天。`,
    plan.dynamicAdjustmentAlert ? `近期外骑动态提醒：${plan.dynamicAdjustmentAlert.suggestedAction}` : '',
    '请用 3 条简明中文要点（总共 160–220 字）给出：1) 本次备赛最关键的能量系统发力点（优先结合上面已从课表库匹配出的具体课程名称说明）；2) 周末团练/长骑与周中质量课的恢复平衡原则；3) 比赛周补给与配速纪律。语气专业克制，不要编造未提供的数据。',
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
