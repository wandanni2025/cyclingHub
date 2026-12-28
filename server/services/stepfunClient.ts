/**
 * Domestic LLM adapter for StepFun (阶跃星辰 https://api.stepfun.com/v1).
 *
 * Design rules:
 * - Deterministic training engines produce all power targets, CP windows, percentiles, and kJ math.
 * - StepFun LLM synthesizes natural Chinese coaching briefings, limiter prescriptions, and ride takeaways.
 * - Reasoning models (step-3.7-flash / step-5) require max_tokens >= 1536 so reasoning_content never
 *   starves final content output.
 * - Never sends raw Strava streams to any LLM endpoint.
 */
import { getServerConfig } from '../config/env.ts';
import type { HexagonReport, TrainingPlan } from '../../src/types.ts';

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
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 20000);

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
        max_tokens: params.maxTokens ?? 1800,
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

  const userPrompt = [
    `目标赛事：${plan.input.raceName}（${plan.input.raceDate}），距离 ${plan.input.distanceKm} km，爬升 ${plan.input.elevationM} m。`,
    `车手基础：FTP ${plan.input.ftp}W，体重 ${plan.input.weightKg}kg（${(plan.input.ftp / plan.input.weightKg).toFixed(2)} W/kg），每周可用 ${plan.input.weeklyHours} 小时，周末高强度团练：${plan.input.weekendHardRide ? '是（替换不叠加）' : '否'}。`,
    `周期划分（共 ${plan.totalWeeks} 周）：${phaseSummary}。`,
    `包含 ≥3h 长骑营养日：${longDays} 天。`,
    plan.dynamicAdjustmentAlert ? `近期外骑动态提醒：${plan.dynamicAdjustmentAlert.suggestedAction}` : '',
    '请用 3 条简明中文要点（总共 160–220 字）给出：1) 本次备赛最关键的能量系统发力点；2) 周末团练/长骑与周中质量课的恢复平衡原则；3) 比赛周补给与配速纪律。语气专业克制，不要编造未提供的数据。',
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
    maxTokens: 1200,
    timeoutMs: 10000,
  });

  if (res.live && res.text) return res;
  return {
    text: summary.intensityFactor >= 0.85 ? '高质量做功到位，注意碳水补库与次日轻松排酸。' : '稳态有氧节奏扎实，持续积累耐力底座。',
    model: 'rule-coach-fallback',
    live: false,
  };
}
