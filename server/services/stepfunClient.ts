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
import { sanitizeAiCustomWorkout } from '../engines/racePlanEngine.ts';
import { buildLast30DaysAudit, formatAudit30dForPrompt } from '../engines/trainingAudit.ts';
import type {
  ActivityRecord,
  AiCustomWorkoutSpec,
  CoachMemoryProfile,
  DailyNutritionDashboard,
  FoodItemEstimate,
  GpxSpecialtyRecommendation,
  HexagonReport,
  MealSlot,
  PlanChatMessage,
  PlanRevisionOp,
  RacePlanInput,
  RaceType,
  TodayCoachRecommendation,
  TrainingAudit30d,
  TrainingPlan,
  WeekdayTrainingRule,
  Workout,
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
  reasoningEffort?: 'low' | 'medium' | 'high';
}): Promise<{ text: string; model: string; live: boolean }> {
  const cfg = getServerConfig();
  const model = params.model || cfg.stepfunModel;

  if (!cfg.stepfunApiKey) {
    return { text: '', model: 'fallback-rule', live: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 22000);
  const supportsReasoningEffort = /^step-(?:3|5|r)/i.test(model);
  const basePayload = {
    model,
    messages: [
      { role: 'system', content: params.system },
      { role: 'user', content: params.user },
    ],
    max_tokens: params.maxTokens ?? 2400,
    temperature: 0.35,
  };

  try {
    let resp = await fetch(`${cfg.stepfunBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.stepfunApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        supportsReasoningEffort
          ? { ...basePayload, reasoning_effort: params.reasoningEffort ?? 'low' }
          : basePayload
      ),
      signal: controller.signal,
    });

    if (resp.status === 400 && supportsReasoningEffort) {
      resp = await fetch(`${cfg.stepfunBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.stepfunApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(basePayload),
        signal: controller.signal,
      });
    }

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

function formatGpxProfileForPrompt(gpx?: RacePlanInput['gpxProfile']): string {
  if (!gpx) return '';
  const climbLines =
    gpx.climbs.length > 0
      ? gpx.climbs
          .slice(0, 6)
          .map(
            (c) =>
              `  · 坡段#${c.index} (${c.category}): km ${c.startKm}–${c.endKm}，长 ${c.lengthKm}km，爬升 +${c.gainM}m，均坡 ${c.avgGradePct}%（最大 ${c.maxGradePct}%），预计爬升约 ${c.estMinutes} 分钟，生理需求：${c.demandLabel}`
          )
          .join('\n')
      : '  · 全程无显著分级长坡，以巡航稳态做功为主';
  return [
    `【已上传 GPX 赛道路书实时地形分析：${gpx.routeName}】`,
    `- 路线总览：距离 ${gpx.distanceKm} km，平抑累计爬升 +${gpx.elevationGainM} m（下降 -${gpx.elevationLossM} m），海拔范围 ${gpx.minEleM}–${gpx.maxEleM} m，最大坡度 ${gpx.maxGradePct}%`,
    `- 物理耗时与负荷预估：${gpx.terrainArchetype}，预计完赛约 ${Math.floor(gpx.estimatedFinishMin / 60)}h ${gpx.estimatedFinishMin % 60}m，预估总做功 ~${gpx.estimatedWorkKj} kJ / ~${gpx.estimatedTss} TSS${
      gpx.lowCadenceTorqueNeeded ? '；含高陡度坡段需低踏频扭矩耐力适应' : ''
    }`,
    `- 爬坡分段明细：\n${climbLines}`,
  ].join('\n');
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
  const isImp = plan.input.goalMode === 'improvement';
  const gpxText = formatGpxProfileForPrompt(plan.input.gpxProfile);

  const userPrompt = [
    isImp
      ? `训练模式：个人能力与短板定向提升｜目标主题：${plan.input.raceName}（专项维度：${plan.input.targetLimiter || 'threshold'}，共 ${plan.totalWeeks} 周，复测日 ${plan.input.raceDate}）。`
      : `训练模式：赛事/路线备赛｜目标：${plan.input.raceName}（${plan.input.raceDate}），距离 ${plan.input.distanceKm} km，爬升 ${plan.input.elevationM} m。`,
    `车手基础：FTP ${plan.input.ftp}W，体重 ${plan.input.weightKg}kg（${(plan.input.ftp / plan.input.weightKg).toFixed(2)} W/kg），每周可用 ${plan.input.weeklyHours} 小时，周末高强度团练：${plan.input.weekendHardRide ? '是（替换不叠加）' : '否'}。`,
    audit30d ? formatAudit30dForPrompt(audit30d) : '',
    gpxText,
    `周期划分（共 ${plan.totalWeeks} 周）：${phaseSummary}。`,
    plan.input.coachNotes ? `用户在对话中明确的个人诉求与约束：${plan.input.coachNotes}` : '',
    matchedLibraryNames ? `已优先从 CyclingHub 950+ 精选课表库匹配的代表课表：${matchedLibraryNames}。` : '',
    `包含 ≥3h 长骑营养日：${longDays} 天。`,
    plan.dynamicAdjustmentAlert ? `近期外骑动态提醒：${plan.dynamicAdjustmentAlert.suggestedAction}` : '',
    '请先结合用户【近 90 天训练量趋势、六维强弱项短板】以及（若有）【GPX 路书各爬坡分段的坡度与预计耗时】，用 3 条简明中文要点（总共 210–290 字）给出：1) 基于近 90 天底盘与短板/GPX 地形的核心周期发力点（优先点名上面已匹配出的具体课程名称，若有 GPX 路书请明确点出关键坡段里程与应对策略）；2) 周末长骑/团练与周中质量课的恢复平衡纪律（最多两次质量刺激不叠加）；3) 营养补碳与减量/复测周执行要点。语气专业克制，不要编造未提供的数据。',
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
 * Flexible AI nutrition coach combining real-time clock window, whether today's ride is ALREADY completed
 * vs still planned, goal (fat_loss / maintain / performance), eaten macros, tomorrow's schedule, and user question.
 */
export async function generateNutritionAiAdvice(params: {
  dashboard: DailyNutritionDashboard;
  weightKg: number;
  ftp: number;
  question?: string;
  tomorrowWorkoutSummary?: string | null;
}): Promise<{ text: string; model: string; live: boolean }> {
  const { dashboard, weightKg, ftp, question, tomorrowWorkoutSummary } = params;
  const b = dashboard.budget;
  const safeW = Math.max(40, Math.min(120, Number(weightKg) || 60));

  const nowChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = nowChina.toISOString().slice(0, 10);
  const hhmm = nowChina.toISOString().slice(11, 16);
  const hour = nowChina.getUTCHours();
  const isToday = dashboard.date === todayYmd;
  const timePeriodZh =
    hour < 10
      ? '早晨/上午'
      : hour < 14
        ? '午间'
        : hour < 17
          ? '下午'
          : hour < 21
            ? '晚间晚餐时段'
            : '夜间临睡前时段';

  const hasCompletedRide = dashboard.dayActivities.length > 0;
  const rideStatusLine = hasCompletedRide
    ? `【今日骑行已完成（绝对禁止再讲今天课前吃什么或骑行中每小时补多少碳水！）】已完成 ${dashboard.dayActivities
        .map(
          (a) =>
            `「${a.name}」${Math.round(a.movingSec / 60)}分钟 / 做功 ${a.workKj} kJ${
              a.npWatts ? ` / NP ${Math.round(a.npWatts)}W` : ''
            }${a.countsAsQuality ? '（高强度质量刺激）' : '（有氧耐力）'}`
        )
        .join('；')}`
    : dashboard.plannedWorkoutTitle || b.trainingKj > 0
      ? `【今日尚有待执行骑行（暂未上传完赛记录）】${dashboard.plannedWorkoutTitle || b.workSource}（预计 ${b.trainingKj} kJ）`
      : '【今日休息恢复日（无骑行消耗）】';

  const mealLines =
    dashboard.meals.length > 0
      ? dashboard.meals
          .map(
            (m) =>
              `- ${SLOT_ZH[m.slot]}：${m.rawText}（${m.totalKcal} kcal｜碳${m.carbG}g 蛋${m.proteinG}g 脂${m.fatG}g）`
          )
          .join('\n')
      : '暂未录入餐食';

  const customFoodNames = (dashboard.customFoods || [])
    .slice(0, 8)
    .map((f) => `${f.name}(${f.kcal}kcal/${f.unit})`)
    .join('、');

  // Comfortable single-meal ceiling scaled to rider body weight (e.g. 50kg -> ~550-750 kcal dinner, 70kg -> ~700-950 kcal)
  const dinnerComfortLow = Math.round((safeW * 11) / 50) * 50;
  const dinnerComfortHigh = Math.round((safeW * 15) / 50) * 50;
  const dinnerProteinG = Math.round(safeW * 0.7);
  const dinnerCarbG = Math.round(safeW * 1.6);

  const systemPrompt = [
    '你是 CyclingHub 随身运动营养师，说话像懂功率训练的真人私教：一针见血、零废话、贴合中国家常餐与外卖场景。',
    '硬性禁令（违反任何一条即为不合格）：',
    '1. 【严禁复读面板数字】界面上方已展示目标热量、已吃热量、剩余热量和碳蛋脂余量，绝对不要写“今日已摄入 X kcal，距离目标还剩 Y kcal，其中碳水余 A g、蛋白余 B g”这种抄面板的废话！',
    '2. 【严禁马后炮】当训练状态标注【今日骑行已完成】时，车手今天已经骑完下车了！绝对禁止再写“课前 2–3h 吃多少碳水”或“骑行中建议 60–90g/h”（除非用户主动追问复盘今天骑中补给）。',
    '3. 【遵守时间与胃容量常识】若当前已是晚间（17:30 后）且账面剩余缺口很大（> 1000 kcal），大概率是白天正餐或骑中能量胶/运动饮料没记全；即便真吃得少，晚间单餐也绝不能硬塞全天两千大卡缺口（顶胃伤睡眠与 HRV）。应按车手体重给出一顿舒适好消化的恢复餐（如单餐 ' +
      `${dinnerComfortLow}–${dinnerComfortHigh} kcal），21:30 后则只给 200–350 kcal 轻补或直接早睡。`,
    '4. 字数控制在 95–155 字，最多分 2–3 个短段，每句都必须是具体结论或可直接照着吃的食物份量，不提及任何模型或厂商名。',
  ].join('\n');

  const userPrompt = [
    isToday
      ? `当前北京时间：${dashboard.date} ${hhmm}（${timePeriodZh}）`
      : `查看日期：${dashboard.date}`,
    `车手参数：体重 ${safeW}kg，FTP ${ftp}W｜营养目标：${b.goalLabel}（${b.deltaKcal >= 0 ? `+${b.deltaKcal}` : b.deltaKcal} kcal）`,
    `今日训练状态：${rideStatusLine}`,
    tomorrowWorkoutSummary
      ? `明日排课：${tomorrowWorkoutSummary}`
      : '明日排课：暂无高强度排课（常规恢复/自由安排）',
    `账面汇总（仅供参考，切勿原样复读）：目标 ${b.targetKcal} kcal（碳${b.carbTargetG}g/蛋${b.proteinTargetG}g/脂${b.fatTargetG}g），已录入 ${dashboard.consumed.kcal} kcal（碳${dashboard.consumed.carbG}g/蛋${dashboard.consumed.proteinG}g/脂${dashboard.consumed.fatG}g），账面差值 ${dashboard.remaining.kcal} kcal（碳${dashboard.remaining.carbG}g/蛋${dashboard.remaining.proteinG}g）`,
    `已录餐食：\n${mealLines}`,
    customFoodNames ? `车手常备食物表：${customFoodNames}` : '',
    question?.trim()
      ? `车手提问：${question.trim()}\n请直接回答车手问题，并结合当前时段与训练完成状态给出具体食物与份量。`
      : '请直接给出当下最实用的饮食诊断与下一餐具体吃法（直接说重点和菜品份量，不要复读账面数字，不要讲已过时段的废话）。',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 1600,
    timeoutMs: 16000,
    reasoningEffort: 'low',
  });

  if (res.live && res.text) {
    return { text: res.text, model: res.model, live: true };
  }

  // Context-aware deterministic fallback (respects completed ride + evening clock + stomach comfort)
  const remKcal = dashboard.remaining.kcal;
  const isEvening = isToday && hour >= 18;
  const isLateNight = isToday && hour >= 21;

  if (hasCompletedRide) {
    const rideSummary =
      dashboard.dayActivities.length === 1
        ? `「${dashboard.dayActivities[0].name}」（${b.trainingKj} kJ）`
        : `今日 ${dashboard.dayActivities.length} 场骑行（共 ${b.trainingKj} kJ）`;
    if (isLateNight) {
      return {
        text: `${rideSummary}已完成。现在已到夜间临睡前，即便账面还有较大余量（若白天正餐或骑中胶/饮料没录全可忽略），也别在睡前硬补大餐以免拖累睡眠与 HRV。\n若确实饿，喝一杯温牛奶/无糖酸奶（约 15g 蛋白）配半根香蕉即可；明早起床正常吃够碳水与鸡蛋${tomorrowWorkoutSummary ? `，为明日${tomorrowWorkoutSummary}备好糖原` : ''}。`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (isEvening && remKcal > 1000) {
      return {
        text: `${rideSummary}已完成。今晚账面缺口较大，大概率白天正餐或骑中补给没记全；哪怕真吃得少，晚餐也别硬塞全天缺口顶胃。\n今晚吃一顿舒服的骑后恢复餐即可（约 ${dinnerComfortLow}–${dinnerComfortHigh} kcal）：1 碗米饭或面条（约 ${dinnerCarbG}g 碳水）+ 150g 清蒸鱼虾/鸡胸/瘦牛肉（约 ${dinnerProteinG}g 蛋白）+ 清炒绿叶菜${tomorrowWorkoutSummary ? `；明日有${tomorrowWorkoutSummary}，明早课前记得先垫 30–50g 快碳` : '，吃完早点休息排酸'}。`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (remKcal < -150) {
      return {
        text: `${rideSummary}已完成，今日能量回填很充分（略超预算 ${Math.abs(remKcal)} kcal 刚好可用于肌糖原超量恢复，完全不必焦虑）。今晚少油少盐、多喝水早睡，明天在非训练餐稍微清爽一点就能自然平衡。`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    return {
      text: `${rideSummary}已完成，接下来这顿重点做骑后糖原与肌肉修复：主食安排约 ${Math.max(45, Math.min(100, dashboard.remaining.carbG))}g 易消化碳水（1 碗米饭/杂粮面/红薯）+ 约 ${Math.max(25, Math.min(42, dashboard.remaining.proteinG))}g 低脂蛋白（150g 鱼虾/瘦肉/鸡胸）+ 一盘时蔬，少重油以免延缓胃排空。`,
      model: 'rule-nutrition-fallback',
      live: false,
    };
  }

  if (remKcal < -150) {
    return {
      text: `今天摄入已略超目标 ${Math.abs(remKcal)} kcal，单日小波动无需焦虑：接下来只喝水或清汤蔬菜，避免高油零食，明天正常按节奏吃即可稳住体重。`,
      model: 'rule-nutrition-fallback',
      live: false,
    };
  }
  if (isEvening && remKcal > 1000) {
    return {
      text: `晚间账面余量还比较多（若有未记录的白天餐食可先补录），晚餐不必强凑账面总额，按 ${dinnerComfortLow}–${dinnerComfortHigh} kcal 吃一顿清爽正餐即可：小碗杂粮饭/面 + 150g 鱼虾或瘦肉 + 两拳绿叶菜，保证睡眠轻松。`,
      model: 'rule-nutrition-fallback',
      live: false,
    };
  }
  return {
    text: `下一顿优先把蛋白质吃够（约 ${Math.max(25, Math.min(42, dashboard.remaining.proteinG))}g，如 150g 瘦牛肉/虾仁/去皮鸡腿）+ 约 ${Math.max(40, Math.min(85, dashboard.remaining.carbG))}g 干净主食碳水 + 充足蔬菜${dashboard.plannedWorkoutTitle ? `；若今天还要骑「${dashboard.plannedWorkoutTitle}」，课前 1.5–2h 留出消化时间并避免高油高纤维` : ''}。`,
    model: 'rule-nutrition-fallback',
    live: false,
  };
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
  const safeFtp = Math.max(80, Number(ftp) || 200);
  const safeW = Math.max(40, Number(weightKg) || 60);
  const avgWatts = Number(a.avgWatts || 0);
  const npWatts = Number(a.npWatts || 0);
  const movingSec = Math.max(0, Number(a.movingSec || 0));
  const distanceKm = Number(a.distanceKm || 0);
  const elevationM = Number(a.elevationM || 0);
  const workKj = Number(a.workKj || 0);
  const intensityFactor = Number(a.intensityFactor || (npWatts > 0 ? npWatts / safeFtp : 0));
  const tss = Number(a.tss || 0);
  const avgHr = a.avgHr ? Number(a.avgHr) : null;
  const workBlocks = Array.isArray(a.workBlocks) ? a.workBlocks : [];
  const cpWindows = a.cpWindows && typeof a.cpWindows === 'object' ? a.cpWindows : {};

  const vi = avgWatts > 0 && npWatts > 0 ? (npWatts / avgWatts).toFixed(2) : null;
  const ef = avgHr && avgHr > 60 && npWatts > 0 ? (npWatts / avgHr).toFixed(2) : null;

  const cpKeys: Array<[string, string]> = [
    ['15', '15s'],
    ['60', '1m'],
    ['300', '5m'],
    ['1200', '20m'],
    ['3600', '60m'],
  ];
  const cpLines = cpKeys
    .map(([k, label]) => {
      const hit = cpWindows[k];
      return hit && Number(hit.watts) > 0
        ? `${label} ${Math.round(Number(hit.watts))}W (${(Number(hit.watts) / safeW).toFixed(2)}W/kg)`
        : null;
    })
    .filter(Boolean)
    .join(' / ');

  const blockLines =
    workBlocks.length > 0
      ? workBlocks
          .slice(0, 6)
          .map(
            (b, i) =>
              `${i + 1}. [${b?.placement === 'fresh' ? '前程' : b?.placement === 'mid' ? '中程' : '后程'}] ${b?.kind || 'interval'} ${Math.round(Number(b?.durationSec || 0) / 60)}m @ ${Math.round(Number(b?.avgWatts || 0))}W (${Math.round(Number(b?.pctFtp || 0))}%FTP${b?.avgHr ? `, HR ${Math.round(Number(b.avgHr))}` : ''}${b?.elevationGainM && Number(b.elevationGainM) >= 15 ? `, +${Math.round(Number(b.elevationGainM))}m` : ''})`
          )
          .join('\n')
      : '未检测到显著高强度做功块（以稳态有氧或无功率记录为主）';

  const zoneSummary =
    a.zoneSeconds && typeof a.zoneSeconds === 'object'
      ? Object.entries(a.zoneSeconds)
          .filter(([, sec]) => Number(sec) >= 60)
          .map(([z, sec]) => `${z} ${Math.round(Number(sec) / 60)}m`)
          .join(' · ')
      : '';

  const userPrompt = [
    `骑行名称：${a.name || '骑行记录'}（${a.date || ''}，${a.sportType === 'VirtualRide' ? '室内骑行台' : '室外骑行'}）`,
    `车手参数：FTP ${safeFtp}W，体重 ${safeW}kg（${(safeFtp / safeW).toFixed(2)} W/kg）${recent7dTss ? `，近7天累计 TSS 约 ${recent7dTss}` : ''}`,
    `核心指标：时长 ${Math.round(movingSec / 60)} 分钟，距离 ${distanceKm} km，爬升 ${elevationM} m，真实做功 ${workKj} kJ`,
    npWatts > 0
      ? `功率与负荷：均功 ${Math.round(avgWatts)}W / NP ${Math.round(npWatts)}W${vi ? ` (VI ${vi})` : ''}，IF ${intensityFactor.toFixed(2)}，TSS ${Math.round(tss)}${avgHr ? `，均心率 ${avgHr}bpm` : ''}${ef ? `，效率因子 EF ${ef}` : ''}${a.decouplingPct !== null && a.decouplingPct !== undefined ? `，后半程功率心率解耦 ${a.decouplingPct}%` : ''}`
      : `心率与负荷：无功率计数据${avgHr ? `，均心率 ${avgHr}bpm` : ''}`,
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
    ? `本场属于有效质量刺激（TSS ${Math.round(tss)}，IF ${intensityFactor.toFixed(2)}），识别到 ${workBlocks.length} 个核心做功块，建议替换本周同类型质量课而非额外叠加。`
    : `本场以有氧耐力/恢复刺激为主（时长 ${Math.round(movingSec / 60)} 分钟，做功 ${workKj} kJ），整体负荷可控，有助于稳固基础代谢与恢复循环。`;
  const pacingNote =
    a.decouplingPct !== null && a.decouplingPct !== undefined
      ? Math.abs(Number(a.decouplingPct)) <= 5
        ? `后半程功率心率解耦仅 ${a.decouplingPct}%，说明当前强度下有氧底座扎实、补水与配速控制到位。`
        : `后半程功率心率解耦达 ${a.decouplingPct}%，提示中后程疲劳累积或碳水/电解质补给略滞后，下次长骑注意前 2 小时就按 60–75g/h 提前补碳。`
      : vi && Number(vi) > 1.12
        ? `本场变异指数 VI 达到 ${vi}，功率波动较明显，偏向团练/变速拉扯节奏，实际肌糖原消耗高于平均功率表象。`
        : `本场输出节奏相对平稳，能较好地完成目标有氧积累。`;
  const nextStep =
    tss >= 120 || a.countsAsQuality
      ? `未来 24–36 小时建议以轻松恢复骑（Z1–Z2 45–60 分钟）或休息为主，今日结合 ${workKj} kJ 做功补足优质碳水与 1.8g/kg 蛋白质。`
      : `恢复代价较低，明天可正常衔接一节甜区（Sweet Spot）或阈值质量课。`;

  return {
    text: `1) 刺激定性：${qualityVerdict}\n2) 亮点与观察：${pacingNote}\n3) 恢复与衔接：${nextStep}`,
    model: 'rule-coach-fallback',
    live: false,
  };
}

export function formatCoachMemoryForPrompt(mem?: CoachMemoryProfile | null): string {
  if (!mem) return '';
  const parts: string[] = [];
  if (mem.workSchedule === 'big_small_week') parts.push('工作作息：大小周（周末骑行日不固定，需弹性安排）');
  else if (mem.workSchedule === 'flexible') parts.push('工作作息：弹性排班');
  if (mem.outdoorStyle === 'feel_outdoor_structured_indoor') {
    parts.push('训练偏好：户外爬坡/团练按感觉骑不塞死板 ERG 组数；结构化高强度放室内骑行台做');
  } else if (mem.outdoorStyle === 'mostly_indoor') {
    parts.push('训练偏好：以室内骑行台结构化课表为主');
  }
  if (mem.taperPreference === 'keep_sharpness') {
    parts.push('赛前减量偏好：不喜欢过度减量导致脚感发软，倾向保留适度短刺激维持敏锐度');
  } else {
    parts.push('赛前减量偏好：标准渐进减量，追求充沛恢复');
  }
  parts.push(`强度课最小恢复间隔：${mem.minHardIntervalHours || 48} 小时`);
  if (mem.strengthDays?.length) {
    const names = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    parts.push(`常规力量日：${mem.strengthDays.map((d) => names[d] || d).join('、')}`);
  }
  if (mem.allowTwoRidesPerDay) parts.push('接受时间长时拆分为一天两骑');
  if (mem.cycleSensitive) parts.push('关注生理周期/黄体期对 HRV、静息心率与体感的影响');
  if (mem.customNotes?.trim()) parts.push(`个人补充偏好：${mem.customNotes.trim()}`);
  return `【车手长期教练记忆档案】\n- ${parts.join('\n- ')}`;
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
  coachMemory?: CoachMemoryProfile | null;
  audit?: TrainingAudit30d;
  gpxRecommendations?: GpxSpecialtyRecommendation[];
}): Promise<{
  reply: string;
  extractedPatch: Partial<RacePlanInput>;
  patchSummary: string[];
  suggestedReplies: string[];
  stage: 'diagnose_and_align' | 'blueprint_ready';
  readyToGenerate: boolean;
}> {
  const todayChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = todayChina.toISOString().slice(0, 10);
  const weekdayZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][todayChina.getUTCDay()];

  const gpx = params.currentInput.gpxProfile || null;
  const audit90 = params.audit || buildLast30DaysAudit(params.recentActivities, params.ftp, params.weightKg);
  const auditPromptText = formatAudit30dForPrompt(audit90);
  const gpxPromptText = formatGpxProfileForPrompt(gpx);
  const gpxRecText =
    params.gpxRecommendations && params.gpxRecommendations.length > 0
      ? [
          '【系统已为该 GPX 路书匹配好的专项候选课程（策略确认后在课程概括中优先点名推荐）】',
          ...params.gpxRecommendations.map(
            (r, i) =>
              `  ${i + 1}. [${r.badge}]「${r.workout.name}」（${Math.round(r.workout.duration_seconds / 60)}m，NP ${Math.round(
                r.workout.normalized_power_pct * 100
              )}%FTP）— ${r.reason}`
          ),
        ].join('\n')
      : '';

  const userTurns = params.messages.filter((m) => m.role === 'user');
  const latestUser = userTurns[userTurns.length - 1]?.content || '';
  const explicitlyAbandonRace = /不比赛|放弃路书|取消比赛|不跑这场|改回纯短板|改成个人提升/.test(latestUser);
  const isPureInitialRoadbookAsk =
    Boolean(gpx) &&
    userTurns.length <= 1 &&
    !/冲站台|冲成绩|PB|稳健完赛|控瓦|每周\s*\d|月\s*\d+日|周[一二三四五六日天]|工作日|课程概括/i.test(latestUser);

  const historyLines = params.messages
    .slice(-10)
    .map((m) => `${m.role === 'user' ? '车手' : 'AI教练'}：${m.content.trim()}`)
    .join('\n');

  const systemPrompt = [
    '你是 CyclingHub 资深功率训练学 AI 教练，擅长【GPX 赛道路书精准拆解与备赛策略制定】和【个人能力短板定向提升】。',
    '核心工作流必须严格分两步，绝不能跳过路书分析与策略沟通直接敷衍“收到”：',
    '【步骤 1：stage="diagnose_and_align", readyToGenerate=false】当车手刚上传 GPX 路书、首次让你解读路书或尚未明确参赛目标策略（如冲成绩/PB 还是稳健完赛、配速策略、比赛日期与每周可练安排）时：',
    '  1) 路书地形拆解：点名路书名称与赛事性质（如名称含 ITT/TT/计时赛 必须点明是单飞无跟风个人计时赛，重点在气动稳态阈值 TTE 与负分段控瓦；有爬坡则必须报出关键坡段的里程、长度、均坡/最大坡度与按她当前 FTP/体重测算的爬升耗时）；',
    '  2) 交叉评估 90 天短板：结合她的 90 天真实骑量、优势项与第一短板，**诚实判断该短板在这场路书上的真实权重**（例如 ITT/长坡赛里 15s 冲刺短板权重很低，真正决胜点是阈值持续耐受/爬坡稳态；多坡起伏拉扯赛里短板才致命）；',
    '  3) 与车手沟通策略：提出 2 个精准问题确认她的参赛策略（① 冲成绩/刷 PB 还是稳健完赛？关键坡段/平路倾向均匀控瓦还是坡段拉瓦？② 比赛日期、每周可练几小时及工作日时长/TT 姿势适应需求？），并在 suggestedReplies 给 3 个可直接点选的中文策略回复！',
    '【步骤 2：stage="blueprint_ready", readyToGenerate=true】当车手已经表达了策略意向、目标或时间约束（或主动要求看课程概括）时：',
    '  1) 确认策略定调与目标配速；',
    '  2) 输出清晰的【课程概括】：按阶段说明每周 2 次质量课 + 1 次长距离的核心训练内容，明确点名上面 GPX 专项候选课与 1:1 路书模拟课的安排逻辑；',
    '  3) 提示车手若方向没问题可点下方按钮生成完整逐日课表，若想改重点可继续提意见，并在 suggestedReplies 给 2 个微调快捷选项。',
    '硬性禁令：',
    '- 只要当前已上传 GPX 路书（hasGpx=true），除非车手明确说“放弃比赛/不跑这场”，**绝对禁止**把 goalMode 改成 "improvement"！必须保持 goalMode="race" 并围绕该 GPX 路书备赛！',
    '- coachNotes 只记录车手明确给出的策略或约束（如“冲站台激进控瓦、工作日≤60m、适应TT休息把”），**绝对禁止**把车手的提问原文（如“结合我上传的路书帮我分析...”）塞进 coachNotes！',
    '- 严禁编造审计或路书里不存在的数据；严禁提及任何底层模型或厂商名。',
    '严格只输出合法 JSON 对象（不要 markdown 代码块或额外解释）：',
    '{',
    '  "stage": "diagnose_and_align | blueprint_ready",',
    '  "reply": "结构清晰的中文教练回复（180-320字，分段清晰，用【】短标题提升可读性）",',
    '  "suggestedReplies": ["给车手一键点选的2-3个中文策略回复短句（每条12-26字）"],',
    '  "extractedPatch": {',
    '    "goalMode": "race | improvement（仅在确实需要切换时填写，有GPX路书时必须保持race）",',
    '    "targetLimiter": "sprint | anaerobic | vo2max | threshold | durability | climbing（可选）",',
    '    "durationWeeks": 4到16的整数（仅用户明确提到周期周数时填写）,',
    '    "raceName": "仅用户明确给出新名称时填写，有GPX时保留路书名",',
    '    "raceDate": "YYYY-MM-DD，仅当用户提到具体比赛日期或几个月/几周后时基于今天精确推算",',
    '    "raceType": "climb | gran_fondo | lake_endurance | criterium（可选）",',
    '    "distanceKm": 数字（可选）,',
    '    "elevationM": 数字（可选）,',
    '    "weeklyHours": 数字 3-25（可选）,',
    '    "availableDays": [1到7的整数数组，仅用户明确可练星期时填写],',
    '    "strengthDays": [1到7整数数组，可选],',
    '    "weekendHardRide": true或false（可选）,',
    '    "coachNotes": "仅记录车手确认的策略/时间/伤病约束，绝不抄提问句"',
    '  },',
    '  "patchSummary": ["简短词条列出本轮实际更新的参数，没改参数时返回空数组 []"],',
    '  "readyToGenerate": true或false（stage 为 diagnose_and_align 时必须为 false；stage 为 blueprint_ready 时为 true）',
    '}',
  ].join('\n');

  const memoryPromptText = formatCoachMemoryForPrompt(params.coachMemory);

  const userPrompt = [
    `今天日期：${todayYmd}（${weekdayZh}）`,
    `车手基础：FTP ${params.ftp}W，体重 ${params.weightKg}kg（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）`,
    auditPromptText,
    gpxPromptText,
    gpxRecText,
    memoryPromptText,
    `当前表单草稿：${JSON.stringify({
      goalMode: gpx && !explicitlyAbandonRace ? 'race' : params.currentInput.goalMode || 'race',
      targetLimiter: params.currentInput.targetLimiter,
      durationWeeks: params.currentInput.durationWeeks,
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
      hasGpx: Boolean(gpx),
    })}`,
    isPureInitialRoadbookAsk
      ? '【本轮提示】车手刚上传路书要求解读，请先执行步骤 1（diagnose_and_align）：深度解读路书地形 + 结合 90 天短板诚实诊断相关性 + 沟通参赛策略（不要急着跳过沟通直接生成）。'
      : '',
    params.activePlan ? `当前已有计划：${params.activePlan.input.raceName}（${params.activePlan.totalWeeks}周）` : '',
    `对话记录：\n${historyLines}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 2400,
    timeoutMs: 22000,
    reasoningEffort: 'low',
  });

  const validTypes: RaceType[] = ['climb', 'gran_fondo', 'lake_endurance', 'criterium'];
  const validLimiters = ['sprint', 'anaerobic', 'vo2max', 'threshold', 'durability', 'climbing'] as const;

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        const rawPatch = parsed.extractedPatch && typeof parsed.extractedPatch === 'object' ? parsed.extractedPatch : {};
        const patch: Partial<RacePlanInput> = {};
        if (rawPatch.goalMode === 'race' || rawPatch.goalMode === 'improvement') {
          // Guardrail: never flip an uploaded GPX race into personal improvement mode unless explicitly requested
          if (!(gpx && !explicitlyAbandonRace && rawPatch.goalMode === 'improvement')) {
            patch.goalMode = rawPatch.goalMode;
          }
        }
        if ((validLimiters as readonly string[]).includes(rawPatch.targetLimiter)) {
          patch.targetLimiter = rawPatch.targetLimiter;
        }
        if (typeof rawPatch.durationWeeks === 'number' && rawPatch.durationWeeks >= 3 && rawPatch.durationWeeks <= 16) {
          patch.durationWeeks = Math.round(rawPatch.durationWeeks);
        }
        if (typeof rawPatch.raceName === 'string' && rawPatch.raceName.trim()) {
          if (!gpx || rawPatch.raceName.trim() !== params.currentInput.raceName) {
            patch.raceName = rawPatch.raceName.trim().slice(0, 44);
          }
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
        if (
          typeof rawPatch.coachNotes === 'string' &&
          rawPatch.coachNotes.trim() &&
          !/^结合我(?:刚)?上传的/.test(rawPatch.coachNotes.trim())
        ) {
          patch.coachNotes = rawPatch.coachNotes.trim().slice(0, 260);
        }

        const stage: 'diagnose_and_align' | 'blueprint_ready' =
          parsed.stage === 'blueprint_ready' || (!isPureInitialRoadbookAsk && Boolean(parsed.readyToGenerate))
            ? 'blueprint_ready'
            : 'diagnose_and_align';
        const readyToGenerate = stage === 'blueprint_ready';

        const patchSummary = Array.isArray(parsed.patchSummary)
          ? parsed.patchSummary
              .map((x: any) => String(x).trim())
              .filter((s: string) => Boolean(s) && !(gpx && !explicitlyAbandonRace && /个人短板提升模式/.test(s)))
              .slice(0, 6)
          : [];
        const suggestedReplies = Array.isArray(parsed.suggestedReplies)
          ? parsed.suggestedReplies.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 3)
          : [];
        const reply =
          typeof parsed.reply === 'string' && parsed.reply.trim()
            ? parsed.reply.trim()
            : '已读取你的路书与近 90 天训练数据，请告诉我这场的目标定位和每周可用时长，我先为你整理课程概括。';

        return {
          reply,
          extractedPatch: patch,
          patchSummary,
          suggestedReplies,
          stage,
          readyToGenerate,
        };
      }
    } catch {
      // fall through to rich deterministic roadbook & strategy coach fallback below
    }
  }

  // Rich deterministic fallback: NEVER discards GPX into improvement mode and ALWAYS genuinely analyzes GPX + 90d ability!
  const patch: Partial<RacePlanInput> = {};
  const summary: string[] = [];
  const ab = audit90.abilityProfile;
  const w90 = audit90.window90d;

  const hMatch = latestUser.match(/每周\D{0,4}(\d+(?:\.\d+)?)\s*(?:小时|h)/i);
  if (hMatch) {
    patch.weeklyHours = Math.max(3, Math.min(25, parseFloat(hMatch[1])));
    summary.push(`每周 ${patch.weeklyHours}h`);
  }
  const kmMatch = !gpx ? latestUser.match(/(\d{2,3})\s*(?:km|公里)/i) : null;
  if (kmMatch) {
    patch.distanceKm = parseInt(kmMatch[1], 10);
    summary.push(`距离 ${patch.distanceKm}km`);
  }
  const elevMatch = !gpx ? latestUser.match(/爬升\D{0,3}(\d{2,4})\s*(?:m|米)?/i) : null;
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

  // GPX Roadbook-Aware Fallback (Stage 1: Diagnose & Align Strategy -> Stage 2: Course Blueprint)
  if (gpx && !explicitlyAbandonRace) {
    const isItt = /(?:^|[^a-z])i?tt(?:[^a-z]|$)|计时赛|个人计时|单飞计时/i.test(gpx.routeName);
    const keyClimb = gpx.climbs.length > 0 ? [...gpx.climbs].sort((a, b) => b.gainM - a.gainM)[0] : null;
    const estH = Math.floor(gpx.estimatedFinishMin / 60);
    const estM = gpx.estimatedFinishMin % 60;
    const estTimeText = estH > 0 ? `${estH}h ${estM}m` : `${estM} 分钟`;
    const avgWkH = w90?.avgWeeklyHours ?? audit90.avgWeeklyHours;
    const hasStrategyAnswer =
      userTurns.length >= 2 ||
      /冲站台|冲成绩|PB|稳健完赛|激进|控瓦|课程概括|每周\s*\d|工作日/i.test(latestUser);

    if (!hasStrategyAnswer) {
      const terrainLine = isItt
        ? `「${gpx.routeName}」是一场 ${gpx.distanceKm} km / ↗${gpx.elevationGainM} m 的个人计时赛（ITT，预计完赛约 ${estTimeText}、~${gpx.estimatedWorkKj} kJ）。全程单飞无跟风，胜负完全取决于可持续阈值稳态（TTE）、气动姿势下的功率保留率与均匀负分段控瓦。`
        : keyClimb
          ? `「${gpx.routeName}」全长 ${gpx.distanceKm} km / ↗${gpx.elevationGainM} m（预计完赛约 ${estTimeText}、~${gpx.estimatedWorkKj} kJ），识别到 ${gpx.climbs.length} 段核心爬坡，决胜坡位于 km ${keyClimb.startKm}（${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%，按你 ${params.ftp}W/${params.weightKg}kg 约需 ${keyClimb.estMinutes} 分钟 @ ${Math.round(keyClimb.targetPctFtp * 100)}%FTP）。`
          : `「${gpx.routeName}」全长 ${gpx.distanceKm} km / ↗${gpx.elevationGainM} m（${gpx.terrainArchetype}，预计完赛约 ${estTimeText}、~${gpx.estimatedWorkKj} kJ），全程无超长高山坡，核心在于稳定高巡航与后程抗衰减。`;

      const limRelLine = ab
        ? isItt && (ab.limiter.key === 'sprint' || ab.limiter.key === 'anaerobic')
          ? `你近 90 天周均 ${avgWkH}h，优势在「${ab.strength.shortLabel}」（Top ${Math.max(1, Math.round(100 - ab.strength.percentile))}%）；虽然第一短板是「${ab.limiter.shortLabel}」，但在单飞 ITT 中冲刺权重极低，真正决定你名次的是 20–60 分钟稳态阈值与气动姿势输出。`
          : `你近 90 天周均 ${avgWkH}h，优势在「${ab.strength.shortLabel}」，第一短板为「${ab.limiter.label}」。针对这条路书，建议在夯实赛道专项输出的同时适度补强短板，避免中后程掉速。`
        : `按你当前 ${params.ftp}W（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）基准，完全有能力打磨出高质量的赛段配速。`;

      const askLine = isItt
        ? `在出课程概括前，先和你对齐两件事：\n1) 目标策略：这场 ITT 你想冲站台/刷 PB（激进压榨 95–102% FTP 巡航），还是稳健控瓦安全完赛？\n2) 备赛条件：比赛具体哪天、每周能练几小时？有没有 TT 休息把/低趴气动姿势需要专项适应？`
        : `在出课程概括前，先和你确认两件事：\n1) 目标策略：这场你想冲成绩/刷 PB，还是按稳健控瓦配速完赛？\n2) 时间安排：比赛日期、每周可练几小时？工作日单次时长有没有上限（比如最多 60 分钟）？`;

      return {
        reply: `【路书地形拆解】\n${terrainLine}\n\n【结合近 90 天能力诊断】\n${limRelLine}\n\n【先确认你的参赛策略】\n${askLine}`,
        extractedPatch: { goalMode: 'race' },
        patchSummary: [],
        suggestedReplies: isItt
          ? [
              '冲成绩/刷 PB：主攻阈值稳态与气动姿势，每周练 8–10h',
              '稳健控瓦完赛：保后程不掉瓦，工作日单次 ≤60 分钟',
              '直接按冲 PB 策略给我出课程概括',
            ]
          : [
              '冲成绩/刷 PB：重点攻决胜坡专项，每周练 8–10h',
              '稳健完赛优先：重有氧耐力与补碳，工作日 ≤60 分钟',
              '直接按这个路书给我出阶段课程概括',
            ],
        stage: 'diagnose_and_align',
        readyToGenerate: false,
      };
    }

    // Stage 2 GPX Blueprint Fallback
    const isAggressive = /冲|PB|站台|激进|突破/.test(latestUser);
    const strategyTag = isAggressive ? '冲成绩 / PB 专项强化策略' : '稳健控瓦 / 抗衰减完赛策略';
    patch.goalMode = 'race';
    patch.coachNotes = `${strategyTag}${/60|一小时|1小时/.test(latestUser) ? '；工作日单次 ≤60m' : ''}${
      /TT|气动|休息把/.test(latestUser) ? '；加入气动/休息把姿势适应' : ''
    }`;
    summary.push(strategyTag);
    const topRecNames = (params.gpxRecommendations || [])
      .slice(0, 3)
      .map((r) => `「${r.workout.name}」(${r.badge})`)
      .join('、');

    return {
      reply: `【策略已对齐】${gpx.routeName} — ${strategyTag}。\n\n【阶段与课程概括】\n• 基础容量期：稳住有氧底盘 + 甜区 Time-in-Zone 延展，打牢持续做功底座；\n• 专项强化期：每周 2 次高质量专项（${
        isItt
          ? '稳态阈值 2×20m / 3×15m + 气动姿势 Over-Under 控瓦'
          : '决胜坡阈值/低踏频扭矩 + 陡坡防拉爆间歇'
      }），严守两质量刺激不叠加；\n• 赛前模拟与减量：排入 ${
        topRecNames || 'GPX 1:1 赛道核心坡段模拟课'
      } 实战演练配速与补碳，赛前 7 天降量保锋。\n\n如果这份课程概括方向没问题，直接点击下方按钮生成完整逐日课表；还想调整每周时长或重点随时告诉我。`,
      extractedPatch: patch,
      patchSummary: summary,
      suggestedReplies: [
        '周中工作日压缩到 60 分钟以内',
        '帮我把每周训练量定在 8 小时并更新概括',
      ],
      stage: 'blueprint_ready',
      readyToGenerate: true,
    };
  }

  // Non-GPX Fallback (personal limiter improvement or manual race setup)
  if (/个人提升|不比赛|纯短板|补强.*短板|提\s*FTP|涨功率/i.test(latestUser)) {
    patch.goalMode = 'improvement';
    if (/冲刺/.test(latestUser)) patch.targetLimiter = 'sprint';
    else if (/无氧/.test(latestUser)) patch.targetLimiter = 'anaerobic';
    else if (/vo2|摄氧/i.test(latestUser)) patch.targetLimiter = 'vo2max';
    else if (/爬坡/.test(latestUser)) patch.targetLimiter = 'climbing';
    else if (/耐久|衰减|长距离/.test(latestUser)) patch.targetLimiter = 'durability';
    else patch.targetLimiter = audit90.abilityProfile?.limiter.key || 'threshold';
    summary.push('个人短板提升模式');
  } else if (/爬坡|长坡|爬山|PR/i.test(latestUser)) {
    patch.raceType = 'climb';
    summary.push('爬坡赛模式');
  } else if (/格兰芬多|fondo|百公里/i.test(latestUser)) {
    patch.raceType = 'gran_fondo';
    summary.push('格兰芬多模式');
  } else if (/环湖|平路|耐力|itt|计时/i.test(latestUser)) {
    patch.raceType = 'lake_endurance';
    summary.push('巡航 / ITT 模式');
  } else if (/绕圈|平路冲刺|拉扯/i.test(latestUser)) {
    patch.raceType = 'criterium';
    summary.push('城市绕圈模式');
  }

  return {
    reply: `已结合你近 90 天训练底盘（周均 ${w90?.avgWeeklyHours ?? audit90.avgWeeklyHours}h${
      ab ? `，第一短板「${ab.limiter.shortLabel}」` : ''
    }）整理好方向${summary.length ? `（${summary.join('、')}）` : ''}。你可以直接点击下方按钮生成完整逐日课表，或者继续补充目标日期、每周可练天数与偏好，我先为你微调课程概括。`,
    extractedPatch: patch,
    patchSummary: summary,
    suggestedReplies: [
      '每周练 8 小时，周中单次不超过 60 分钟',
      '以稳步提升阈值为主，周末保留一次长骑',
    ],
    stage: 'blueprint_ready',
    readyToGenerate: true,
  };
}

/**
 * Daily On-Demand AI Coach ("今天练什么 / 动态调课"):
 * Reads past-30d audit, user's persistent Coach Memory, today's scheduled workout (if any),
 * and real-time life/body signals (sleep, HRV, leg soreness, period, tight time, outdoor ride),
 * then picks 1-2 matching workouts from the real 956-workout catalog with a 1-10 difficulty rating
 * and empathetic, guilt-free rationale.
 */
export async function generateTodayCoachDecision(params: {
  ftp: number;
  weightKg: number;
  recentActivities: ActivityRecord[];
  coachMemory?: CoachMemoryProfile | null;
  todayPlannedTitle?: string | null;
  todayPlannedPurpose?: string | null;
  quickTags: string[];
  userNote: string;
  availableMin?: number | null;
  candidates: Workout[];
}): Promise<TodayCoachRecommendation> {
  const todayChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = todayChina.toISOString().slice(0, 10);
  const weekdayZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][todayChina.getUTCDay()];

  const audit30d = buildLast30DaysAudit(params.recentActivities, params.ftp, params.weightKg);
  const auditPrompt = formatAudit30dForPrompt(audit30d);
  const memoryPrompt = formatCoachMemoryForPrompt(params.coachMemory);

  const signalStr = [...params.quickTags, params.userNote.trim()].filter(Boolean).join('；');
  const wantsRecover = /睡不好|HRV|生理期|经期|黄体|腿酸|累|困|状态差|发烧|烫伤|休息|恢复/.test(signalStr);
  const wantsOutdoor = /户外|爬坡|团练|外骑/.test(signalStr);
  const wantsHard = /状态极佳|状态很好|加量|刺激|冲|间歇|阈值|vo2/i.test(signalStr) && !wantsRecover;

  const candidateLines = params.candidates
    .slice(0, 8)
    .map(
      (w) =>
        `- id="${w.id}" | 名称="${w.name}" | 分类=${w.category} | 时长=${Math.round(w.duration_seconds / 60)}m | 强度=${Math.round(w.normalized_power_pct * 100)}%FTP | 标签=${w.tags.slice(0, 4).join(',')}`
    )
    .join('\n');

  const systemPrompt = [
    '你是 CyclingHub 的随身 AI 骑行私教，负责帮车手做【今日动态调课】决策。',
    '核心原则：',
    '1. 【用户需求第一，课表库只是编排参考】下面提供的课表库仅作结构参考，**绝不是只能从里面选**！只要车手提出了具体时长、功率、踏频、间歇结构或体感要求（或现有参考库不够贴合），优先直接原创编排 1 节专属 `customWorkouts` 原生 `%FTP` 课表（精准写出 Warmup / IntervalsT / SteadyState / Cooldown 分段、功率百分比与踏频），再附 0–1 节参考库备选即可。',
    '2. 严禁居高临下说教，严禁建议去看心理医生；若车手因生理期/睡眠差/腿酸/HRV低/加班需要减量或换轻松课，必须结合近30天真实数据明确肯定这是“科学恢复而不是偷懒”，消除内疚感。',
    '3. 尊重车手的长期教练记忆（如户外按感觉骑不塞死板组数、强度至少隔48h、支持拆一天两骑等）。',
    '4. 必须量化给出本次推荐课程的 1–10 分难度标尺（1=纯恢复荡腿，5=稳健有氧/甜区，8=高强度阈值/VO2，10=比赛极限）以及预期腿感，让车手心中有数。',
    '输出必须是严格合法 JSON（不带代码块）：',
    '{',
    '  "readinessLevel": "go | adjust | recover | outdoor_flex",',
    '  "readinessLabel": "4-6字状态短标签，如：科学恢复 / 建议降阶 / 户外弹性 / 状态在线",',
    '  "verdictTitle": "一句有力度的中文决策结论（14-28字）",',
    '  "difficultyScore": 1到10的整数,',
    '  "expectedLegFeel": "12-28字描述预期腿感，例如：轻盈微热，下车后腿部比上车更松",',
    '  "coachRationale": "80-170字中文建议：先引用近30天真实负荷或近7天趋势，再解释今天为什么要这样练/调，并给1条可执行细节（如心率上限、踏频或补碳提示）",',
    '  "outdoorTip": "仅当车手提到户外/团练或偏好户外弹性时给1句户外执行边界（否则为null）",',
    '  "customWorkouts": [',
    '    {',
    '      "name": "中文直白课名（如：定制低踏频爬坡甜区｜3×10m @ 88%）",',
    '      "description": "一句说明编排逻辑与踏频/补碳提示",',
    '      "category": "recovery | endurance | tempo | sweetspot | threshold | vo2max | anaerobic | sprint",',
    '      "blocks": [',
    '        {"type": "Warmup", "durationMin": 10, "powerLowPct": 50, "powerHighPct": 70},',
    '        {"type": "IntervalsT", "repeat": 3, "onMin": 10, "offMin": 4, "onPowerPct": 88, "offPowerPct": 56, "cadence": 70, "text": "主段说明"},',
    '        {"type": "Cooldown", "durationMin": 8, "powerLowPct": 60, "powerHighPct": 45}',
    '      ]',
    '    }',
    '  ],',
    '  "selectedWorkoutIds": ["可选：从参考库挑0到1个真实id作为备选"]',
    '}',
  ].join('\n');

  const userPrompt = [
    `今天日期：${todayYmd}（${weekdayZh}）`,
    `车手基础：FTP ${params.ftp}W，体重 ${params.weightKg}kg（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）`,
    auditPrompt,
    memoryPrompt,
    params.todayPlannedTitle
      ? `今日原计划：${params.todayPlannedTitle}${params.todayPlannedPurpose ? `（${params.todayPlannedPurpose}）` : ''}`
      : '今日原计划：暂无已排定课表',
    `车手今日实时状态标签：${params.quickTags.length ? params.quickTags.join('、') : '未点选'}`,
    `车手补充说明：${params.userNote.trim() || '无'}`,
    params.availableMin ? `今日可用时长上限：约 ${params.availableMin} 分钟` : '',
    `参考课表库范例（仅作编排参考与可选备选，不必局限于此）：\n${candidateLines}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 2400,
    timeoutMs: 22000,
    reasoningEffort: 'low',
  });

  const byId = new Map(params.candidates.map((w) => [w.id, w]));

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const first = cleaned.indexOf('{');
      const last = cleaned.lastIndexOf('}');
      if (first >= 0 && last > first) {
        const parsed = JSON.parse(cleaned.slice(first, last + 1));
        const customCompiled: Workout[] = Array.isArray(parsed.customWorkouts)
          ? parsed.customWorkouts
              .slice(0, 2)
              .map((spec: AiCustomWorkoutSpec, idx: number) =>
                sanitizeAiCustomWorkout(spec, {
                  idPrefix: `ai_today_${todayYmd.replace(/-/g, '')}_${idx}`,
                })
              )
              .filter((w: Workout | null): w is Workout => Boolean(w))
          : [];
        const picked = Array.isArray(parsed.selectedWorkoutIds)
          ? parsed.selectedWorkoutIds
              .map((id: any) => byId.get(String(id)))
              .filter(Boolean) as Workout[]
          : [];
        const combined = [...customCompiled, ...picked].slice(0, 2);
        const validLevels = ['go', 'adjust', 'recover', 'outdoor_flex'] as const;
        const level = validLevels.includes(parsed.readinessLevel)
          ? parsed.readinessLevel
          : wantsRecover
          ? 'recover'
          : wantsOutdoor
          ? 'outdoor_flex'
          : 'adjust';
        const diff = Math.min(10, Math.max(1, Math.round(Number(parsed.difficultyScore) || (wantsRecover ? 3 : 6))));
        return {
          date: todayYmd,
          readinessLevel: level,
          readinessLabel: String(parsed.readinessLabel || (wantsRecover ? '科学恢复' : '动态微调')).slice(0, 14),
          verdictTitle: String(parsed.verdictTitle || '已结合近期负荷为你微调今日训练').slice(0, 48),
          difficultyScore: diff,
          expectedLegFeel: String(parsed.expectedLegFeel || '呼吸平稳、腿部可控，不强撑掉频').slice(0, 48),
          coachRationale: String(parsed.coachRationale || '').trim() || audit30d.coachOpeningInsight,
          outdoorTip: typeof parsed.outdoorTip === 'string' && parsed.outdoorTip.trim() ? parsed.outdoorTip.trim() : null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: combined.length > 0 ? combined : params.candidates.slice(0, 2),
        };
      }
    } catch {
      // fall through to deterministic coach fallback
    }
  }

  if (wantsRecover) {
    const easyPicks = params.candidates.filter((w) => w.normalized_power_pct <= 0.72).slice(0, 2);
    return {
      date: todayYmd,
      readinessLevel: 'recover',
      readinessLabel: '科学恢复',
      verdictTitle: '今天改做轻松有氧排酸，这是科学恢复不是偷懒',
      difficultyScore: 3,
      expectedLegFeel: '双腿轻盈微热，下车后反而比上车更松快',
      coachRationale: `你近 30 天已累计完成 ${audit30d.totalRides} 场骑行（周均 ${audit30d.avgWeeklyHours}h，${audit30d.qualityCount} 次质量刺激）。在睡眠偏少、腿酸或生理期波动时强顶高强度只会透支恢复，把今天降阶为 Z1–Z2 轻松踩踏（控制呼吸可顺畅对话、心率保持低位），能把前期的训练适应真正“落袋为安”。`,
      outdoorTip: wantsOutdoor ? '如果出门骑车，建议选平路咖啡骑，遇到坡稳住轻齿比高踏频，不拉扯。' : null,
      plannedTitle: params.todayPlannedTitle || null,
      recommendedWorkouts: easyPicks.length > 0 ? easyPicks : params.candidates.slice(0, 2),
    };
  }

  if (wantsOutdoor) {
    const picks = params.candidates.slice(0, 2);
    return {
      date: todayYmd,
      readinessLevel: 'outdoor_flex',
      readinessLabel: '户外弹性',
      verdictTitle: '户外按体感自由发挥，长坡控节奏不盲目追死瓦数',
      difficultyScore: 6,
      expectedLegFeel: '上坡有扎实发力感，后半程仍留有余力',
      coachRationale: `你近 30 天周均 ${audit30d.avgWeeklyHours}h（${audit30d.statusTag}）。户外骑行不必被死板 ERG 组数绑住：平路巡航保持 Z2 省体能，遇到主坡再按 88–98% FTP 体感稳步推进，并记得每小时补足 60g 碳水；如果临时改室内，可直接选用下方两节对应课表。`,
      outdoorTip: '前 30 分钟充分热身不猛拉；爬坡按体感稳定输出，避免前段起步过猛掏空无氧。',
      plannedTitle: params.todayPlannedTitle || null,
      recommendedWorkouts: picks,
    };
  }

  if (wantsHard) {
    const hardPicks = params.candidates.filter((w) => w.normalized_power_pct >= 0.8).slice(0, 2);
    return {
      date: todayYmd,
      readinessLevel: 'go',
      readinessLabel: '状态在线',
      verdictTitle: '状态在线！适合安排一节高质量甜区 / 阈值或 VO2 刺激',
      difficultyScore: 8,
      expectedLegFeel: '中后段大腿有明显酸胀感，但能咬住踏频稳步收官',
      coachRationale: `近 30 天共 ${audit30d.totalRides} 场（周均 ${audit30d.avgWeeklyHours}h，${audit30d.qualityCount} 次质量刺激），当前基础足以承接一次高质量课。建议做好 15 分钟渐进热身，并在课中补充碳水；练完确保接下来至少留出 ${params.coachMemory?.minHardIntervalHours || 48} 小时轻骑或休息间隔。`,
      outdoorTip: null,
      plannedTitle: params.todayPlannedTitle || null,
      recommendedWorkouts: hardPicks.length > 0 ? hardPicks : params.candidates.slice(0, 2),
    };
  }

  return {
    date: todayYmd,
    readinessLevel: 'adjust',
    readinessLabel: '稳健推进',
    verdictTitle: '用一节结构清晰的中等有氧 / 甜区课稳步积累',
    difficultyScore: 5,
    expectedLegFeel: '呼吸略深但可控，练完不会透支明天状态',
    coachRationale: `结合你近 30 天底盘（${audit30d.totalRides} 场 / 周均 ${audit30d.avgWeeklyHours}h / ${audit30d.statusTag}）与今天的可用时间，优先选一节节奏流畅、疲劳性价比高的课表稳住周训练量；如果上车热身 15 分钟后感觉腿特别沉，可随时降低 5% 强度转为纯 Z2。`,
    outdoorTip: null,
    plannedTitle: params.todayPlannedTitle || null,
    recommendedWorkouts: params.candidates.slice(0, 2),
  };
}

const WEEKDAY_ZH_LIST = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function parseChineseWeekdayMentions(text: string): number[] {
  const map: Array<[RegExp, number]> = [
    [/周一|星期一|礼拜一/, 1],
    [/周二|星期二|礼拜二/, 2],
    [/周三|星期三|礼拜三/, 3],
    [/周四|星期四|礼拜四/, 4],
    [/周五|星期五|礼拜五/, 5],
    [/周六|星期六|礼拜六/, 6],
    [/周日|周天|星期日|星期天|礼拜天/, 7],
  ];
  const found: number[] = [];
  for (const [re, wd] of map) {
    if (re.test(text)) found.push(wd);
  }
  return found;
}

const VALID_RULE_FOCUSES = new Set([
  'recovery',
  'endurance',
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'climbing',
]);

function inferFocusFromChinese(text: string, durationMin: number): WeekdayTrainingRule['focus'] {
  if (/恢复|排酸|轻松/.test(text)) return 'recovery';
  if (/爬坡|长坡|高山|低踏频|合欢山|武岭|扭矩/.test(text)) return 'climbing';
  if (/vo2|摄氧/i.test(text) && !/不要|别|去掉|减少.*vo2/i.test(text)) return 'vo2max';
  if (/阈值|ftp|itt|计时/i.test(text)) return 'threshold';
  if (/甜区|sweet/i.test(text)) return 'sweetspot';
  if (/节奏|tempo/i.test(text)) return 'tempo';
  return durationMin >= 120 ? 'endurance' : 'endurance';
}

/**
 * Extracts explicit recurring weekday + duration rules from Chinese feedback
 * (e.g. "每周周三固定为 3 小时骑行日" or "周三安排 3h 有氧长坡" -> { weekday: 3, durationMin: 180, focus: 'climbing' }).
 */
function extractExplicitWeekdayDurationRule(
  text: string
): { weekday: number; durationMin: number; focus: WeekdayTrainingRule['focus']; isRecurring: boolean } | null {
  const weekdays = parseChineseWeekdayMentions(text);
  if (weekdays.length !== 1) return null;
  const hMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:个?小时|h\b|hr)/i);
  const mMatch = text.match(/(\d{2,3})\s*(?:分钟|分\b|m\b|min)/i);
  let durationMin = 0;
  if (hMatch) {
    durationMin = Math.round(parseFloat(hMatch[1]) * 60);
  } else if (mMatch) {
    durationMin = parseInt(mMatch[1], 10);
  }
  if (durationMin < 25 || durationMin > 360) return null;
  const isRecurring = /每周|固定|以后|每个|一直|长期|常规/.test(text);
  return {
    weekday: weekdays[0],
    durationMin,
    focus: inferFocusFromChinese(text, durationMin),
    isRecurring,
  };
}

/**
 * Translates natural-language user modification feedback on an existing TrainingPlan
 * into surgical day-level / recurring-weekday bespoke operations, prioritizing the user's
 * exact requirements over the static reference workout catalog.
 */
export async function reviseTrainingPlanWithAi(params: {
  plan: TrainingPlan;
  feedback: string;
  selectedWeek?: number;
  ftp: number;
  weightKg: number;
  coachMemory?: CoachMemoryProfile | null;
}): Promise<{
  mode: 'patch_days' | 'regenerate_with_patch';
  reply: string;
  dayOps: PlanRevisionOp[];
  inputPatch?: Partial<RacePlanInput>;
  live: boolean;
}> {
  const { plan, feedback, ftp, weightKg } = params;
  const focusWeek = Math.max(1, Math.min(plan.totalWeeks, params.selectedWeek || 1));
  const explicitRule = extractExplicitWeekdayDurationRule(feedback);

  // Include focused week + next week so AI sees exact dates and weekday mappings
  const visibleDays = plan.days.filter(
    (d) => d.weekIndex === focusWeek || d.weekIndex === focusWeek + 1 || d.weekIndex === 1
  );
  const scheduleLines = visibleDays
    .slice(0, 21)
    .map(
      (d) =>
        `W${d.weekIndex} ${d.date} (${WEEKDAY_ZH_LIST[d.weekday]}): [${d.dayType}] 「${d.title}」${
          d.workout
            ? ` ${Math.round(d.workout.duration_seconds / 60)}m / NP ${Math.round(
                d.workout.normalized_power_pct * 100
              )}%FTP`
            : ''
        }`
    )
    .join('\n');

  const gpxPrompt = formatGpxProfileForPrompt(plan.input.gpxProfile);
  const memoryPrompt = formatCoachMemoryForPrompt(params.coachMemory);

  const systemPrompt = [
    '你是 CyclingHub 的 AI 骑行教练，正在根据车手对【已生成训练计划】的修改意见，精准修改课表。',
    '核心原则（必须严格执行）：',
    '1. 【用户需求第一，课表库只是编排参考】绝不强行套用不匹配时长或结构的课表库老课表！',
    '   - 当车手提出【固定星期几 + 具体时长/内容】（例如“每周周三固定 3 小时有氧/长坡”、“每周二四压缩到 50 分钟”）时，**必须使用 `op: "set_weekday_rule"`**（带精确 `weekday` 和 `durationMin`，如 3 小时 = `180`，并可附原创 `customWorkout` 分段 blocks），绝不要只改总周时长而不改对应星期！',
    '   - 当车手对某一天提出具体的时长、间歇结构、踏频、功率或风格要求（例如“周四改成 4×8m 90% 68rpm 低踏频爬坡”、“周六改成 2h 有氧+最后 20m 甜区”）时，**必须使用 `op: "set_custom_workout"`** 原创编排完整 `%FTP` 分段 `blocks`（总时长精确贴合车手要求）！',
    '   - 只有车手只提了泛泛大类（如“随便换一节轻松有氧”）时，才用 `replace_workout`。',
    '2. 绝大多数修改必须选 `mode: "patch_days"`，精准改对应日期或固定星期，不打乱用户满意的其他日期；仅当修改全局比赛日期/总周期周数时才用 `mode: "regenerate_with_patch"`（且若含固定星期时长规则，必须在 `inputPatch.weekdayOverrides` 中同步写明！）。',
    '3. 回复必须实事求是，严格与实际输出的 `dayOps` 一致，绝不口头承诺未执行的修改！所有日期必须严格使用给定排期里的 YYYY-MM-DD（默认针对当前第 ' +
      focusWeek +
      ' 周）。',
    '严格只输出合法 JSON 对象（不要 markdown 代码块或额外解释）：',
    '{',
    '  "mode": "patch_days | regenerate_with_patch",',
    '  "reply": "给车手的简明修改说明（65-140字，直接说改了哪天/精确时长/结构，无废话）",',
    '  "dayOps": [',
    '    {"op": "set_weekday_rule", "weekday": 3, "durationMin": 180, "focus": "climbing", "label": "周三 3h 长坡有氧耐力", "customWorkout": {"name": "周三长坡耐力｜3h Z2+长坡甜区", "category": "sweetspot", "blocks": [{"type":"Warmup","durationMin":15,"powerLowPct":48,"powerHighPct":68},{"type":"SteadyState","durationMin":55,"powerPct":68,"cadence":88},{"type":"IntervalsT","repeat":3,"onMin":20,"offMin":10,"onPowerPct":84,"offPowerPct":62,"cadence":72},{"type":"SteadyState","durationMin":10,"powerPct":66},{"type":"Cooldown","durationMin":10,"powerLowPct":60,"powerHighPct":45}]}},',
    '    {"op": "set_custom_workout", "date": "YYYY-MM-DD", "focusNote": "按要求定制", "workout": {"name": "低踏频爬坡｜4×8m @ 90%", "category": "threshold", "blocks": [{"type":"Warmup","durationMin":10,"powerLowPct":50,"powerHighPct":72},{"type":"IntervalsT","repeat":4,"onMin":8,"offMin":4,"onPowerPct":90,"offPowerPct":56,"cadence":68},{"type":"Cooldown","durationMin":8,"powerLowPct":60,"powerHighPct":45}]}},',
    '    {"op": "set_rest", "date": "YYYY-MM-DD", "isStrength": false, "reason": "..."},',
    '    {"op": "swap_day", "dateA": "YYYY-MM-DD", "dateB": "YYYY-MM-DD"},',
    '    {"op": "replace_workout", "date": "YYYY-MM-DD", "targetCategory": "sweetspot", "durationMin": 60, "focusNote": "..."},',
    '    {"op": "scale_week_intensity", "weekIndex": 1, "direction": "easier | harder | shorter", "maxDurationMin": 60}',
    '  ],',
    '  "inputPatch": {',
    '    "weeklyHours": 14,',
    '    "availableDays": [2,3,4,6,7],',
    '    "strengthDays": [1],',
    '    "weekendHardRide": true,',
    '    "durationWeeks": 6,',
    '    "weekdayOverrides": {"3": {"durationMin": 180, "focus": "climbing", "label": "周三 3h 长坡有氧耐力"}},',
    '    "coachNotes": "合并后的长期偏好"',
    '  }',
    '}',
  ].join('\n');

  const userPrompt = [
    `当前计划：「${plan.input.raceName}」（共 ${plan.totalWeeks} 周，每周 ${plan.input.weeklyHours}h，骑行日 ${plan.input.availableDays
      .map((w) => WEEKDAY_ZH_LIST[w])
      .join('、')}）`,
    `车手参数：FTP ${ftp}W，体重 ${weightKg}kg`,
    plan.input.coachNotes ? `现有备忘：${plan.input.coachNotes}` : '',
    gpxPrompt,
    memoryPrompt,
    `用户当前正在查看：第 ${focusWeek} 周`,
    `当前排期明细：\n${scheduleLines}`,
    `车手修改意见：${feedback.trim()}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 2400,
    timeoutMs: 22000,
    reasoningEffort: 'low',
  });

  const validDates = new Set(plan.days.map((d) => d.date));
  const validCats = new Set([
    'recovery',
    'endurance',
    'tempo',
    'sweetspot',
    'threshold',
    'vo2max',
    'anaerobic',
    'sprint',
    'gpx_sim',
  ]);

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const first = cleaned.indexOf('{');
      const last = cleaned.lastIndexOf('}');
      if (first >= 0 && last > first) {
        const parsed = JSON.parse(cleaned.slice(first, last + 1));
        const mode: 'patch_days' | 'regenerate_with_patch' =
          parsed.mode === 'regenerate_with_patch' ? 'regenerate_with_patch' : 'patch_days';

        const dayOps: PlanRevisionOp[] = [];
        if (Array.isArray(parsed.dayOps)) {
          for (const raw of parsed.dayOps) {
            if (!raw || typeof raw !== 'object') continue;
            if (raw.op === 'set_weekday_rule') {
              const wd = Math.round(Number(raw.weekday));
              const dur = Math.round(Number(raw.durationMin));
              if (wd >= 1 && wd <= 7 && dur >= 25 && dur <= 360) {
                dayOps.push({
                  op: 'set_weekday_rule',
                  weekday: wd,
                  durationMin: dur,
                  focus: VALID_RULE_FOCUSES.has(String(raw.focus)) ? raw.focus : undefined,
                  label: typeof raw.label === 'string' ? raw.label.slice(0, 44) : undefined,
                  customWorkout:
                    raw.customWorkout && Array.isArray(raw.customWorkout.blocks)
                      ? raw.customWorkout
                      : undefined,
                  applyWeeks: Array.isArray(raw.applyWeeks)
                    ? raw.applyWeeks.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1)
                    : undefined,
                });
              }
            } else if (
              raw.op === 'set_custom_workout' &&
              validDates.has(String(raw.date)) &&
              raw.workout &&
              Array.isArray(raw.workout.blocks)
            ) {
              dayOps.push({
                op: 'set_custom_workout',
                date: String(raw.date),
                workout: raw.workout,
                focusNote: typeof raw.focusNote === 'string' ? raw.focusNote.slice(0, 120) : undefined,
              });
            } else if (raw.op === 'set_rest' && validDates.has(String(raw.date))) {
              dayOps.push({
                op: 'set_rest',
                date: String(raw.date),
                isStrength: Boolean(raw.isStrength),
                reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 100) : undefined,
              });
            } else if (
              raw.op === 'swap_day' &&
              validDates.has(String(raw.dateA)) &&
              validDates.has(String(raw.dateB))
            ) {
              dayOps.push({ op: 'swap_day', dateA: String(raw.dateA), dateB: String(raw.dateB) });
            } else if (
              raw.op === 'replace_workout' &&
              validDates.has(String(raw.date)) &&
              validCats.has(String(raw.targetCategory))
            ) {
              dayOps.push({
                op: 'replace_workout',
                date: String(raw.date),
                targetCategory: raw.targetCategory,
                durationMin: typeof raw.durationMin === 'number' ? raw.durationMin : undefined,
                maxNpPct: typeof raw.maxNpPct === 'number' ? raw.maxNpPct : undefined,
                focusNote: typeof raw.focusNote === 'string' ? raw.focusNote.slice(0, 120) : undefined,
              });
            } else if (
              raw.op === 'scale_week_intensity' &&
              ['easier', 'harder', 'shorter'].includes(String(raw.direction))
            ) {
              const wi = Math.max(1, Math.min(plan.totalWeeks, Math.round(Number(raw.weekIndex) || focusWeek)));
              dayOps.push({
                op: 'scale_week_intensity',
                weekIndex: wi,
                direction: raw.direction,
                maxDurationMin: typeof raw.maxDurationMin === 'number' ? raw.maxDurationMin : undefined,
              });
            }
          }
        }

        let inputPatch: Partial<RacePlanInput> | undefined;
        if (parsed.inputPatch && typeof parsed.inputPatch === 'object') {
          const rp = parsed.inputPatch;
          const patch: Partial<RacePlanInput> = {};
          if (typeof rp.weeklyHours === 'number' && rp.weeklyHours >= 3 && rp.weeklyHours <= 25) {
            patch.weeklyHours = Math.round(rp.weeklyHours * 2) / 2;
          }
          if (Array.isArray(rp.availableDays)) {
            const days = Array.from(
              new Set(rp.availableDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
            ).sort((a, b) => a - b) as number[];
            if (days.length >= 2) patch.availableDays = days;
          }
          if (Array.isArray(rp.strengthDays)) {
            patch.strengthDays = Array.from(
              new Set(rp.strengthDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
            ).sort((a, b) => a - b) as number[];
          }
          if (typeof rp.weekendHardRide === 'boolean') patch.weekendHardRide = rp.weekendHardRide;
          if (typeof rp.durationWeeks === 'number' && rp.durationWeeks >= 3 && rp.durationWeeks <= 16) {
            patch.durationWeeks = Math.round(rp.durationWeeks);
          }
          if (rp.weekdayOverrides && typeof rp.weekdayOverrides === 'object') {
            const cleanOverrides: Record<number, WeekdayTrainingRule> = {};
            for (const [k, val] of Object.entries(rp.weekdayOverrides as Record<string, any>)) {
              const wd = Number(k);
              const dur = Number(val?.durationMin);
              if (Number.isInteger(wd) && wd >= 1 && wd <= 7 && Number.isFinite(dur) && dur >= 25 && dur <= 360) {
                cleanOverrides[wd] = {
                  durationMin: Math.round(dur),
                  focus: VALID_RULE_FOCUSES.has(String(val?.focus)) ? val.focus : undefined,
                  label: typeof val?.label === 'string' ? val.label.slice(0, 44) : undefined,
                  customWorkout:
                    val?.customWorkout && Array.isArray(val.customWorkout.blocks)
                      ? val.customWorkout
                      : undefined,
                };
              }
            }
            if (Object.keys(cleanOverrides).length > 0) {
              patch.weekdayOverrides = { ...(plan.input.weekdayOverrides || {}), ...cleanOverrides };
            }
          }
          if (typeof rp.coachNotes === 'string' && rp.coachNotes.trim()) {
            patch.coachNotes = rp.coachNotes.trim().slice(0, 260);
          }
          if (Object.keys(patch).length > 0) inputPatch = patch;
        }

        // Truthfulness Guardrail: if user explicitly requested a weekday + duration (e.g. "每周周三固定 3 小时"),
        // ensure it is ALWAYS enacted in dayOps / weekdayOverrides — never silently dropped to a 77m catalog card!
        if (explicitRule) {
          const hasMatchingRuleOp = dayOps.some(
            (op) => op.op === 'set_weekday_rule' && op.weekday === explicitRule.weekday
          );
          if (mode === 'regenerate_with_patch') {
            inputPatch = inputPatch || {};
            if (!inputPatch.weekdayOverrides?.[explicitRule.weekday]) {
              inputPatch.weekdayOverrides = {
                ...(plan.input.weekdayOverrides || {}),
                ...(inputPatch.weekdayOverrides || {}),
                [explicitRule.weekday]: {
                  durationMin: explicitRule.durationMin,
                  focus: explicitRule.focus,
                  label: `${WEEKDAY_ZH_LIST[explicitRule.weekday]}定制 ${
                    explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
                      ? `${explicitRule.durationMin / 60}h`
                      : `${explicitRule.durationMin}m`
                  }`,
                },
              };
            }
          } else if (explicitRule.isRecurring && !hasMatchingRuleOp) {
            dayOps.push({
              op: 'set_weekday_rule',
              weekday: explicitRule.weekday,
              durationMin: explicitRule.durationMin,
              focus: explicitRule.focus,
              label: `${WEEKDAY_ZH_LIST[explicitRule.weekday]}定制 ${
                explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
                  ? `${explicitRule.durationMin / 60}h`
                  : `${explicitRule.durationMin}m`
              }`,
            });
          }
        }

        if ((mode === 'patch_days' && dayOps.length > 0) || (mode === 'regenerate_with_patch' && inputPatch)) {
          return {
            mode,
            reply:
              typeof parsed.reply === 'string' && parsed.reply.trim()
                ? parsed.reply.trim()
                : '已按你的修改意见更新对应训练课表与营养预算。',
            dayOps,
            inputPatch,
            live: true,
          };
        }
      }
    } catch {
      // fall through to deterministic parser below
    }
  }

  // Deterministic Chinese revision fallback so feedback ALWAYS works cleanly
  const txt = feedback.trim();
  const weekDays = plan.days.filter((d) => d.weekIndex === focusWeek);
  const mentionedWeekdays = parseChineseWeekdayMentions(txt);
  const dayOps: PlanRevisionOp[] = [];

  if (explicitRule) {
    dayOps.push({
      op: 'set_weekday_rule',
      weekday: explicitRule.weekday,
      durationMin: explicitRule.durationMin,
      focus: explicitRule.focus,
      label: `${WEEKDAY_ZH_LIST[explicitRule.weekday]}定制 ${
        explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
          ? `${explicitRule.durationMin / 60}h`
          : `${explicitRule.durationMin}m`
      }`,
      applyWeeks: explicitRule.isRecurring ? undefined : [focusWeek],
    });
  } else if (/互换|调换|挪到|改到/.test(txt) && mentionedWeekdays.length >= 2) {
    const da = weekDays.find((d) => d.weekday === mentionedWeekdays[0]);
    const db = weekDays.find((d) => d.weekday === mentionedWeekdays[1]);
    if (da && db) {
      dayOps.push({ op: 'swap_day', dateA: da.date, dateB: db.date });
    }
  } else if (/休息|出差|没空|不骑|停一天/.test(txt) && mentionedWeekdays.length >= 1) {
    const isStrength = /力量/.test(txt);
    for (const wd of mentionedWeekdays) {
      const target = weekDays.find((d) => d.weekday === wd);
      if (target) dayOps.push({ op: 'set_rest', date: target.date, isStrength, reason: txt.slice(0, 80) });
    }
  } else if (/周末.*(?:短|压缩|减|改到|不超过)|长骑.*(?:短|压缩|小时|h)/i.test(txt)) {
    const hm = txt.match(/(\d+(?:\.\d+)?)\s*(?:小时|h)/i);
    const minM = txt.match(/(\d{2,3})\s*(?:分|m)/i);
    const durMin = hm ? Math.round(parseFloat(hm[1]) * 60) : minM ? parseInt(minM[1], 10) : 120;
    const longTarget = [...weekDays].reverse().find((d) => d.dayType === 'long' || d.weekday >= 6);
    if (longTarget) {
      dayOps.push({
        op: 'set_weekday_rule',
        weekday: longTarget.weekday,
        durationMin: Math.max(45, Math.min(240, durMin)),
        focus: 'endurance',
        label: `周末长骑 ${durMin >= 120 && durMin % 60 === 0 ? `${durMin / 60}h` : `${durMin}m`}`,
        applyWeeks: /每周|固定/.test(txt) ? undefined : [focusWeek],
      });
    }
  } else if (/工作日|周中/.test(txt) && /(?:不超过|最多|压缩|以内|分钟|小时|h)/i.test(txt)) {
    const minM = txt.match(/(\d{2,3})\s*(?:分|m)/i);
    const capMin = minM ? parseInt(minM[1], 10) : 60;
    for (const d of weekDays) {
      if (d.weekday <= 5 && d.workout && d.workout.duration_seconds > capMin * 60 + 300) {
        dayOps.push({
          op: 'replace_workout',
          date: d.date,
          targetCategory: d.dayType === 'quality' ? 'sweetspot' : 'endurance',
          durationMin: capMin,
          focusNote: `工作日单次时长控制在 ${capMin} 分钟内`,
        });
      }
    }
  } else if (/模拟|路书|gpx/i.test(txt) && plan.input.gpxProfile) {
    const qTarget =
      (mentionedWeekdays[0] && weekDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
      weekDays.find((d) => d.dayType === 'quality') ||
      weekDays.find((d) => d.dayType !== 'rest');
    if (qTarget) {
      dayOps.push({
        op: 'replace_workout',
        date: qTarget.date,
        targetCategory: 'gpx_sim',
        focusNote: '按你的要求排入 GPX 1:1 赛道核心坡段模拟课',
      });
    }
  } else if (/低踏频|爬坡|甜区|阈值|vo2|无氧|冲刺|恢复|轻松/i.test(txt)) {
    const targetCat:
      | 'recovery'
      | 'endurance'
      | 'tempo'
      | 'sweetspot'
      | 'threshold'
      | 'vo2max'
      | 'anaerobic'
      | 'sprint' = /恢复|轻松|排酸/.test(txt)
      ? 'recovery'
      : /vo2|摄氧/i.test(txt) && !/不要|别|去掉|换掉.*vo2/i.test(txt)
        ? 'vo2max'
        : /无氧/.test(txt)
          ? 'anaerobic'
          : /冲刺/.test(txt)
            ? 'sprint'
            : /低踏频|爬坡/.test(txt)
              ? 'threshold'
              : /阈值/.test(txt)
                ? 'threshold'
                : 'sweetspot';
    const targetDay =
      (mentionedWeekdays[0] && weekDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
      weekDays.find((d) => d.dayType === 'quality') ||
      weekDays.find((d) => d.dayType !== 'rest');
    if (targetDay) {
      dayOps.push({
        op: 'replace_workout',
        date: targetDay.date,
        targetCategory: targetCat,
        durationMin: targetDay.workout ? Math.round(targetDay.workout.duration_seconds / 60) : 60,
        focusNote: txt.slice(0, 90),
      });
    }
  } else if (/降|轻松|太难|太累|太狠|减量/.test(txt)) {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'easier' });
  } else if (/加难|太轻|太简单|加强度|狠一点/.test(txt)) {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'harder' });
  } else {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'easier' });
  }

  return {
    mode: 'patch_days',
    reply: explicitRule
      ? `已将${explicitRule.isRecurring ? '每周' : `第 ${focusWeek} 周`}${WEEKDAY_ZH_LIST[explicitRule.weekday]}固定调整为 ${
          explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
            ? `${explicitRule.durationMin / 60} 小时`
            : `${explicitRule.durationMin} 分钟`
        }定制课表，并同步更新了当日热量与碳水预算。`
      : `收到你的意见，已直接为你调整第 ${focusWeek} 周对应课表，并同步更新了当日训练热量与碳水预算。`,
    dayOps,
    live: false,
  };
}

/**
 * Composes 2–3 bespoke native %FTP workouts tailored directly to the user's specific coachNotes,
 * GPX route climbs, or 90-day limiter during plan generation — treating the static catalog as a
 * structural reference rather than a rigid pool.
 */
export async function composeCustomWorkoutsForPlan(
  plan: TrainingPlan,
  audit90d?: TrainingAudit30d
): Promise<PlanRevisionOp[]> {
  const hasCustomIntent = Boolean(
    plan.input.coachNotes?.trim() || plan.input.gpxProfile || plan.input.goalMode === 'improvement'
  );
  if (!hasCustomIntent) return [];

  // Pick up to 3 signature quality/long slots in Weeks 1–2 (skipping race day, taper, gpx_route_sim, or explicit weekday overrides)
  const targetSlots = plan.days
    .filter(
      (d) =>
        d.weekIndex <= 2 &&
        d.phase !== 'Taper' &&
        (d.dayType === 'quality' || d.dayType === 'long') &&
        d.stimulusTag !== 'race_day' &&
        d.stimulusTag !== 'milestone_retest' &&
        d.stimulusTag !== 'gpx_route_sim' &&
        !d.stimulusTag.startsWith('weekday_override_')
    )
    .slice(0, 3);

  if (targetSlots.length === 0) return [];

  const slotLines = targetSlots
    .map(
      (d) =>
        `- date="${d.date}" (W${d.weekIndex} ${WEEKDAY_ZH_LIST[d.weekday]}, ${d.phase}, 目标时长约 ${Math.round(
          (d.workout?.duration_seconds || 3600) / 60
        )}m, 当前参考课="${d.title}", 目的="${d.purpose}")`
    )
    .join('\n');

  const gpxText = formatGpxProfileForPrompt(plan.input.gpxProfile);
  const limiterText = audit90d?.abilityProfile
    ? `90天画像：${audit90d.abilityProfile.riderType}，优势 ${audit90d.abilityProfile.strength.shortLabel}，第一短板 ${audit90d.abilityProfile.limiter.label}`
    : '';

  const res = await callStepFunChat({
    system: [
      '你是 CyclingHub 功率训练课表编排师。请根据车手的具体目标、GPX 路书地形、90 天短板和个人诉求，为下面 2–3 个核心训练日原创编排专属的原生 `%FTP` 结构化课表（现有参考课仅作时长与结构参考，请完全以车手需求为第一优先）。',
      '要求：',
      '1. 每节课使用清晰的中文名称（含组数/强度/踏频亮点，如「高山低踏频爬坡甜区｜3×14m @ 88% (70rpm)」或「ITT 气动稳态阈值｜2×20m @ 96%」）；',
      '2. 每节课 blocks 必须包含 Warmup、主段（SteadyState 或 IntervalsT，标注合理的 cadence 踏频）、Cooldown，总时长严格贴合对应 slot 的目标时长（±10 分钟内）；',
      '3. 严格只输出合法 JSON：{"customDays":[{"date":"YYYY-MM-DD","focusNote":"一句说明为何按车手需求这样编排","workout":{"name":"...","description":"...","category":"sweetspot|threshold|vo2max|endurance|tempo|anaerobic|sprint","blocks":[...]}}]}',
    ].join('\n'),
    user: [
      `计划名称：${plan.input.raceName}（${plan.input.goalMode === 'improvement' ? '个人短板提升' : '赛事备赛'}）`,
      `车手参数：FTP ${plan.input.ftp}W，体重 ${plan.input.weightKg}kg`,
      limiterText,
      plan.input.coachNotes ? `车手明确需求与约束（第一优先）：${plan.input.coachNotes}` : '',
      gpxText,
      `待原创编排的核心训练日：\n${slotLines}`,
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 2400,
    timeoutMs: 18000,
    reasoningEffort: 'low',
  });

  if (!res.live || !res.text) return [];
  try {
    const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first < 0 || last <= first) return [];
    const parsed = JSON.parse(cleaned.slice(first, last + 1));
    const allowedDates = new Set(targetSlots.map((d) => d.date));
    const ops: PlanRevisionOp[] = [];
    if (Array.isArray(parsed.customDays)) {
      for (const item of parsed.customDays) {
        if (!item || !allowedDates.has(String(item.date)) || !item.workout || !Array.isArray(item.workout.blocks)) {
          continue;
        }
        ops.push({
          op: 'set_custom_workout',
          date: String(item.date),
          workout: item.workout,
          focusNote: typeof item.focusNote === 'string' ? item.focusNote.slice(0, 120) : undefined,
        });
      }
    }
    return ops;
  } catch {
    return [];
  }
}

export type { PlanChatMessage };
