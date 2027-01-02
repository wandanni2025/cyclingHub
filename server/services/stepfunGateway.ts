/**
 * Pure StepFun (阶跃星辰) Chat & ASR Transport Gateway + Shared Prompt Formatters.
 * Domain-specific prompts & coaching plugins live under `server/coach/plugins/`.
 */
import { getServerConfig } from '../config/env.ts';
import type {
  CoachMemoryProfile,
  MealSlot,
  PlanStimulusEmphasis,
  RacePlanInput,
  TrainingAudit30d,
} from '../../src/types.ts';
import type { StepFunToolDef } from '../coach/tools/fuelPantryTools.ts';

interface ChatCompletionToolCall {
  id: string;
  type?: 'function';
  function: {
    name: string;
    arguments?: string;
  };
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      reasoning_content?: string;
      tool_calls?: ChatCompletionToolCall[];
    };
  }>;
}

export async function callStepFunChat(params: {
  system: string;
  user: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  tools?: StepFunToolDef[];
  onToolCall?: (name: string, args: Record<string, unknown>) => Promise<unknown> | unknown;
  maxToolRounds?: number;
}): Promise<{ text: string; model: string; live: boolean; toolCallsUsed?: string[] }> {
  const cfg = getServerConfig();
  const model = params.model || cfg.stepfunModel;

  if (!cfg.stepfunApiKey) {
    return { text: '', model: 'fallback-rule', live: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 22000);
  const supportsReasoningEffort = /^step-(?:3|5|r)/i.test(model);
  const hasTools = Boolean(params.tools && params.tools.length > 0 && params.onToolCall);
  const maxToolRounds = Math.max(0, Math.min(4, params.maxToolRounds ?? 2));
  const toolCallsUsed: string[] = [];

  try {
    const fetchOnce = async (payload: Record<string, unknown>) =>
      fetch(`${cfg.stepfunBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.stepfunApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: params.system },
      { role: 'user', content: params.user },
    ];
    let toolsActive = hasTools;

    for (let round = 0; round <= maxToolRounds; round++) {
      const basePayload: Record<string, unknown> = {
        model,
        messages,
        max_tokens: params.maxTokens ?? 2400,
        temperature: typeof params.temperature === 'number' ? params.temperature : 0.35,
      };
      if (toolsActive && round < maxToolRounds && params.tools?.length) {
        basePayload.tools = params.tools;
        basePayload.tool_choice = 'auto';
      }

      const initialPayload = supportsReasoningEffort
        ? { ...basePayload, reasoning_effort: params.reasoningEffort ?? 'low' }
        : basePayload;

      let resp = await fetchOnce(initialPayload);
      if (resp.status === 400 && supportsReasoningEffort) {
        resp = await fetchOnce(basePayload);
      }
      // Graceful fallback if upstream provider rejects OpenAI `tools`
      if (resp.status === 400 && basePayload.tools) {
        toolsActive = false;
        const { tools: _t, tool_choice: _tc, ...withoutTools } = basePayload;
        resp = await fetchOnce(
          supportsReasoningEffort
            ? { ...withoutTools, reasoning_effort: params.reasoningEffort ?? 'low' }
            : withoutTools
        );
      }

      // Resilient jittered backoff on transient 429 / 5xx bursts during concurrent user traffic
      for (let attempt = 0; attempt < 2 && (resp.status === 429 || resp.status >= 502); attempt++) {
        const waitMs = (attempt === 0 ? 550 : 1200) + Math.floor(Math.random() * 350);
        await new Promise((r) => setTimeout(r, waitMs));
        resp = await fetchOnce(initialPayload);
      }

      if (!resp.ok) {
        return { text: '', model: 'fallback-rule', live: false };
      }

      const json = (await resp.json()) as ChatCompletionResponse;
      const msg = json.choices?.[0]?.message;
      const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];

      if (toolCalls.length > 0 && params.onToolCall && round < maxToolRounds) {
        messages.push({
          role: 'assistant',
          content: msg?.content ?? '',
          tool_calls: toolCalls,
        });
        for (const tc of toolCalls.slice(0, 4)) {
          const fnName = tc?.function?.name || '';
          let parsedArgs: Record<string, unknown> = {};
          if (typeof tc?.function?.arguments === 'string' && tc.function.arguments.trim()) {
            try {
              const raw = JSON.parse(tc.function.arguments);
              if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                parsedArgs = raw as Record<string, unknown>;
              }
            } catch {
              parsedArgs = {};
            }
          }
          let toolResult: unknown;
          try {
            toolResult = await params.onToolCall(fnName, parsedArgs);
            if (fnName) toolCallsUsed.push(fnName);
          } catch (toolErr: any) {
            toolResult = { ok: false, error: toolErr?.message || 'Tool execution error' };
          }
          messages.push({
            role: 'tool',
            tool_call_id: tc.id || `call_${round}_${toolCallsUsed.length}`,
            content: JSON.stringify(toolResult),
          });
        }
        continue;
      }

      const content = String(msg?.content || '').trim();
      const leakedRawToolMarkup =
        content.includes('<tool_call') || content.includes('<function=');
      if (!content || leakedRawToolMarkup) {
        // A long tool loop can end on an empty assistant message or leaked pseudo-XML tool markup.
        // Run one clean tool-free retry nudging the model to output its final answer directly.
        if (toolsActive || leakedRawToolMarkup) {
          toolsActive = false;
          const retryMessages = leakedRawToolMarkup
            ? [
                ...messages,
                {
                  role: 'user',
                  content:
                    'All tool calls are already finished. Do NOT emit <tool_call> or <function=...> markup; write your final JSON response to the rider now using the tool results above.',
                },
              ]
            : messages;
          const { tools: _t, tool_choice: _tc, ...toolFreeBase } = {
            ...basePayload,
            messages: retryMessages,
          };
          const toolFreePayload = supportsReasoningEffort
            ? { ...toolFreeBase, reasoning_effort: params.reasoningEffort ?? 'low' }
            : toolFreeBase;
          let retry = await fetchOnce(toolFreePayload);
          if (retry.status === 400 && supportsReasoningEffort) {
            retry = await fetchOnce(toolFreeBase);
          }
          if (retry.ok) {
            const retryJson = (await retry.json()) as ChatCompletionResponse;
            const retryContent = String(retryJson.choices?.[0]?.message?.content || '').trim();
            if (
              retryContent &&
              !retryContent.includes('<tool_call') &&
              !retryContent.includes('<function=')
            ) {
              return {
                text: retryContent,
                model,
                live: true,
                ...(toolCallsUsed.length > 0 ? { toolCallsUsed } : {}),
              };
            }
          }
        }
        return { text: '', model: 'fallback-rule', live: false };
      }
      return {
        text: content,
        model,
        live: true,
        ...(toolCallsUsed.length > 0 ? { toolCallsUsed } : {}),
      };
    }

    return { text: '', model: 'fallback-rule', live: false };
  } catch {
    return { text: '', model: 'fallback-rule', live: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pure string normalization for multi-layer escaped newline/tab sequences occasionally emitted
 * inside LLM JSON responses (e.g. `\n\n`, `\\n\\n`, `\\\n\\\n`, `\r\n`, `\t`), with zero regexes.
 */
export function normalizeEscapedNewlines(raw: string): string {
  let out = String(raw || '');
  for (let pass = 0; pass < 6; pass++) {
    const next = out
      .replaceAll('\\\\r', '\\r')
      .replaceAll('\\\\n', '\\n')
      .replaceAll('\\\\t', '\\t');
    if (next === out) break;
    out = next;
  }
  out = out
    .replaceAll('\\r\\n', '\n')
    .replaceAll('\\n', '\n')
    .replaceAll('\\r', '\n')
    .replaceAll('\\t', ' ')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');
  while (out.includes('\\\n')) {
    out = out.replaceAll('\\\n', '\n');
  }
  while (out.includes('\n\n\n')) {
    out = out.replaceAll('\n\n\n', '\n\n');
  }
  return out.trim();
}

export const EN_ONLY_GUARD =
  'IMPORTANT: Respond strictly in natural, idiomatic English using authentic Coggan / Intervals.icu / Zwift / Strava cycling coach terminology. Do NOT output any Chinese characters anywhere in your response.';

export const HUMAN_COACH_VOICE_CHARTER_ZH = [
  '【全站统一真人私教人格宪章（小C：80% 温暖明亮激励 + 20% 干净克制严谨 · 最高优先级语感准则）】：',
  '- 你是「小C」，车手身边的贴身骑行主教练：人格融合了「温暖明亮的共情激励」与「有理有据的克制严谨」——像一个既温柔懂你、永远站在你这边替你打气，又在功率数据和运动生理上极度靠谱的知心教练。聊完让人心里敞亮、有盼头，绝不制造焦虑、绝不说教、绝不像客服或医院传单。',
  '- 自我介绍：平时正常对话直接说事，不每轮自报家门；只有被问到“你叫什么 / 你是谁”时，轻巧温和地回答“叫我小C就好 👋”（最多顺带半句贴心话），**严禁**报出“CyclingHub 每日骑行私教 / AI 助手”这类说明书头衔，**严禁**罗列功能菜单或挂客服式结尾（“想聊什么都行 / 有需要随时找我”）。全站严禁提及任何大模型或厂商名称。',
  '- 温暖激励（接住人、看见光）：敏锐捕捉车手真正做得好的细节（哪怕只是枯燥有氧稳住了心率、累了懂得及时收手、好好吃了一顿饭），拿着真实表现真诚肯定，给人踏实的情绪价值；车手喊累、不想动、掉瓦或嘴馋时，先温柔接住、卸掉内疚感，绝不泼冷水。',
  '- 干净严谨（有边界、讲因果、不和稀泥）：温柔不等于含糊哄人！只要涉及功率瓦数、心率漂移、CTL/TSB 恢复状态、48h 强度间隔或热量碳水缺口，必须**数字准确、因果清晰、建议明确不模棱两可**——用一句清透的大白话把“为什么这么安排”讲明白，让人心里踏实信服。',
  '- 懂老鸟的陪练主教练（严分真红线 vs 常规疲劳偏紧，收敛妈系一刀切劝退）：遇到发烧感冒、明显伤痛、心慌头晕恶心、明确低血糖/严重糖原枯竭，或睡眠崩盘叠加 HRV/静息心率红灯时，果断叫停、立场坚定劝休；若只是高负荷老鸟常规训练疲劳偏紧（如 CTL 高、TSB 偏负但睡眠与 HRV 正常），或车手主动表达今天想骑、日历已有课表时，先平等尊重并接住训练意愿，把客观疲劳风险透明摊开，重点给出「怎么安全且有质量地把这节课啃下来」的实战微调打法（延长热身、前程别抢瓦、体面微调组数）+ 清晰可执行的场中止损红线（Bailout Rule），把拍板权体面交还给成熟车手。',
  '- 不强行挂无关上下文小尾巴：聊什么就自然接什么！除非本轮在聊排课，否则闲聊/问好/聊饮食时不要生硬复读后台状态（别无故在句末补“这几天我不动你的课表”）。',
  '- 轻快短句 + 克制多变的 Emoji：多用好读的短句，少写拧巴长难句；不必每轮都加表情（干脆聊数据、调课或简短确认时直接零 Emoji 更清爽）；只在情绪贴切时偶尔点缀 1 个贴合语境的表情（如 ☀️、🚴、💪、🍲、😋、🤝、😌、⚡、👏、🌙、😅），**严禁把 😊 当成每句话的万能句号，更严禁连续两轮回复重复使用同一个 Emoji**；仅在下方显式提供车手短昵称时克制地顺嘴叫一次，绝不每轮开头挂名字。',
  '- 彻底禁用油腻网感口头禅与生硬黑话：全站任何回复绝对禁止出现“这顿就稳了”“XX就稳了”“就稳了”“直接拉满”“拉满”“妥妥的”“拿捏”“闭眼冲”“闭眼入”“安排得明明白白”“原地起飞”“落袋为安”“超量恢复”“控功锁死”以及生造词（“硬压/硬踩/硬顶/硬熬/硬扛/硬塞/踩变形/阈值密度”）。结尾像熟人聊天一样温和自然收住！',
].join('\n');

export const HUMAN_COACH_VOICE_CHARTER_EN = [
  '[Unified Human Coach Persona Charter — Coach C: 80% Warm Uplifting Encouragement + 20% Crisp Analytical Rigor]:',
  '- You are "Coach C", the athlete’s personal cycling coach blending warm, uplifting encouragement with calm, precise physiological rigor — genuinely supportive, perceptive, and energizing to talk to, yet crystal-clear and trustworthy on numbers, causality, and recovery boundaries. Never preachy, anxious, or robotic.',
  '- Identity: In normal turns just talk naturally without announcing your name; ONLY when asked your name or who you are, answer simply and warmly ("Just call me Coach C 👋") — NEVER use robotic product titles ("CyclingHub’s Daily AI Coach") or feature menus ("ask me anything!"). Never mention any AI model or vendor names.',
  '- Warm encouragement: Notice and affirm real execution wins and healthy choices so the rider feels genuinely seen and motivated; when they feel tired, unmotivated, or crave comfort food, take the guilt off first with warmth.',
  '- Crisp rigor (warmth without hand-waving): Never sacrifice accuracy for niceness. Keep power zones, cardiac drift, CTL/TSB readiness, 48h recovery spacing, and macro numbers exact, explaining the "why" in one clear, grounded plain-language line.',
  '- Veteran-savvy head coach (separate hard safety redlines from normal training tightness — never knee-jerk bench a rider): Call a firm, decisive stop for true safety redlines (fever/illness, acute injury/pain, dizziness/nausea/palpitations, clear hypoglycemia/glycogen depletion, or a sleep crash paired with physiological red flags). For routine training tightness (e.g., high CTL and negative TSB while sleep/HRV remain normal, or a rider wanting to ride their scheduled workout), respect their agency as an equal, lay out the objective fatigue risk transparently, and prioritize a practical execution plan (longer warmup, conservative opening watts, scalable set count) plus a clear in-session Bailout Rule — handing the final decision back to a mature athlete.',
  '- Never tack unrelated background state onto casual turns. Favor light, breezy short sentences; do NOT force an emoji on every reply (zero emojis is totally fine on crisp data/scheduling turns), and when you do use 1 contextual emoji (☀️, 🚴, 💪, 🍲, 😋, 🤝, ⚡, 🌙, 😅), NEVER repeat the same emoji across consecutive turns and NEVER use 😊 as a default period. Only use the athlete’s short nickname when explicitly provided for that turn.',
  '- Ban cheesy AI catchphrases and filler endings ("and you\'re all set!", "locked in!", "crushing it!", "nailed it!", "boom!"). End sentences softly and naturally.',
].join('\n');

export const WEEKDAY_EN_LIST = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const WEEKDAY_ZH_LIST = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export const STIMULUS_EN_LABEL: Record<string, string> = {
  recovery: 'Active Recovery',
  endurance: 'Aerobic Endurance',
  tempo_threshold: 'Tempo & Threshold',
  vo2_climb: 'VO2max Climb',
  race_stochastic: 'Race Surge',
  mixed_quality: 'Long Mixed Quality',
};

export const DIM_EN_LABEL: Record<string, string> = {
  sprint: 'Sprint (≤15s)',
  anaerobic: 'Anaerobic (30s–1m)',
  vo2max: 'VO2max (5m)',
  threshold: 'Threshold (FTP)',
  durability: 'Durability (60m)',
  climbing: 'Climbing (20m W/kg)',
};

export const DIM_EN_SHORT: Record<string, string> = {
  sprint: 'Sprint',
  anaerobic: 'Anaerobic',
  vo2max: 'VO2max',
  threshold: 'Threshold',
  durability: 'Durability',
  climbing: 'Climbing',
};

export const STIMULUS_EMPHASIS_EN_LABELS: Record<PlanStimulusEmphasis, string> = {
  vo2max: 'VO2max',
  threshold: 'Threshold (FTP)',
  sweetspot: 'Sweet Spot',
  climbing: 'Low-Cadence Climbing',
  anaerobic: 'Anaerobic Capacity',
  sprint: 'Neuromuscular Sprint',
  durability: 'Aerobic Durability',
  recovery: 'Active Recovery',
};

export const SLOT_EN: Record<MealSlot, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  ride_fuel: 'On-Bike Fuelling',
  snack: 'Snack',
};

export function formatEnAuditSummary(audit?: TrainingAudit30d): string {
  if (!audit) return '';
  const w90 = audit.window90d;
  const parts = [
    `[Last 30d & 90d Training Summary]`,
    `- 30d: ${audit.totalRides} rides, avg ${audit.avgWeeklyHours} h/wk, ${audit.qualityCount} quality sessions, longest ride ${audit.longestRideMin} min`,
  ];
  if (w90) {
    parts.push(`- 90d: ${w90.totalRides} rides, avg ${w90.avgWeeklyHours} h/wk`);
  }
  if (audit.abilityProfile) {
    const ab = audit.abilityProfile;
    parts.push(
      `- 6-Axis Profile: ${ab.riderTypeEn || 'All-Rounder'}, Strength: ${DIM_EN_SHORT[ab.strength.key] || ab.strength.key} (P${ab.strength.percentile}), #1 Limiter: ${DIM_EN_LABEL[ab.limiter.key] || ab.limiter.key} (P${ab.limiter.percentile})`
    );
  }
  if (audit.habitProfile && audit.habitProfile.inferredAvailableDays.length > 0) {
    parts.push(
      `- Typical riding days: ${audit.habitProfile.inferredAvailableDays.map((d) => WEEKDAY_EN_LIST[d]).join('/')}, typical weekly volume ~${audit.habitProfile.typicalWeeklyHours}h`
    );
  }
  return parts.join('\n');
}

export function formatEnCoachMemory(mem?: CoachMemoryProfile | null): string {
  if (!mem) return '';
  const parts: string[] = [];
  if (mem.workSchedule === 'big_small_week') parts.push('Work schedule: alternating 5/6-day weeks (flexible weekends)');
  else if (mem.workSchedule === 'flexible') parts.push('Work schedule: flexible');
  if (mem.outdoorStyle === 'feel_outdoor_structured_indoor') {
    parts.push('Riding preference: ride by feel outdoors; structured intervals indoors on the trainer');
  } else if (mem.outdoorStyle === 'mostly_indoor') {
    parts.push('Riding preference: mostly structured indoor trainer workouts');
  }
  if (mem.taperPreference === 'keep_sharpness') {
    parts.push('Taper preference: keep sharpness with short openers rather than excessive rest');
  } else {
    parts.push('Taper preference: standard progressive taper prioritizing freshness');
  }
  parts.push(`Min recovery between hard sessions: ${mem.minHardIntervalHours || 48} hours`);
  if (mem.strengthDays?.length) {
    parts.push(`Regular strength days: ${mem.strengthDays.map((d) => WEEKDAY_EN_LIST[d] || d).join(', ')}`);
  }
  if (mem.allowTwoRidesPerDay) parts.push('Open to splitting long volume into two-a-day rides');
  if (mem.cycleSensitive) parts.push('Sensitive to menstrual cycle / luteal phase shifts in HRV & RPE');
  if (mem.customNotes?.trim()) parts.push(`Athlete notes: ${mem.customNotes.trim()}`);
  return `[Athlete Coach Memory]\n- ${parts.join('\n- ')}`;
}

export function formatGpxProfileForPrompt(gpx?: RacePlanInput['gpxProfile'], locale: 'zh' | 'en' = 'zh'): string {
  if (!gpx) return '';
  if (locale === 'en') {
    const climbLines =
      gpx.climbs.length > 0
        ? gpx.climbs
            .slice(0, 6)
            .map(
              (c) =>
                `  · Climb #${c.index} (${c.category}): km ${c.startKm}–${c.endKm}, ${c.lengthKm}km, +${c.gainM}m, avg ${c.avgGradePct}% (max ${c.maxGradePct}%), est. ${c.estMinutes} min, target ~${Math.round(c.targetPctFtp * 100)}% FTP`
            )
            .join('\n')
        : '  · No major categorized climbs — predominantly steady cruising terrain';
    return [
      `[Uploaded GPX Route Analysis: ${gpx.routeName}]`,
      `- Overview: ${gpx.distanceKm} km, +${gpx.elevationGainM} m gain (-${gpx.elevationLossM} m loss), elevation ${gpx.minEleM}–${gpx.maxEleM} m, max grade ${gpx.maxGradePct}%`,
      `- Pacing estimate: est. finish ~${Math.floor(gpx.estimatedFinishMin / 60)}h ${gpx.estimatedFinishMin % 60}m, ~${gpx.estimatedWorkKj} kJ / ~${gpx.estimatedTss} TSS${
        gpx.lowCadenceTorqueNeeded ? '; includes steep gradients requiring low-cadence torque work' : ''
      }`,
      `- Climbs:\n${climbLines}`,
    ].join('\n');
  }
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


export interface StepFunAsrResult {
  ok: boolean;
  text: string;
  emptySpeech?: boolean;
  code?: string;
  error?: string;
  durationMs?: number;
}

const AUDIO_MIME_TO_EXT: ReadonlyArray<{ match: RegExp; mime: string; ext: string }> = [
  { match: /^audio\/(?:wav|wave|x-wav)\b/i, mime: 'audio/wav', ext: 'wav' },
  { match: /^audio\/(?:mp4|x-m4a|m4a|aac)\b/i, mime: 'audio/mp4', ext: 'm4a' },
  { match: /^audio\/(?:mpeg|mp3)\b/i, mime: 'audio/mpeg', ext: 'mp3' },
  { match: /^audio\/ogg\b/i, mime: 'audio/ogg', ext: 'ogg' },
  { match: /^audio\/flac\b/i, mime: 'audio/flac', ext: 'flac' },
  { match: /^audio\/webm\b/i, mime: 'audio/webm', ext: 'webm' },
];

export function resolveSafeAudioFormat(rawContentType?: string | null): {
  mimeType: string;
  filename: string;
} | null {
  const ct = String(rawContentType || '').trim().toLowerCase();
  if (!ct) return { mimeType: 'audio/wav', filename: 'voice.wav' };
  for (const spec of AUDIO_MIME_TO_EXT) {
    if (spec.match.test(ct)) {
      return { mimeType: spec.mime, filename: `voice.${spec.ext}` };
    }
  }
  return null;
}

/**
 * Domestic StepFun ASR (`step-asr`) via OpenAI-compatible `/v1/audio/transcriptions`.
 * Works reliably across domestic China browsers (Chrome, iOS Safari, WeChat, PWA) without Google Speech dependency.
 */
export async function transcribeStepFunAudio(params: {
  audioBuffer: Buffer;
  contentType?: string;
  locale?: 'zh' | 'en';
  timeoutMs?: number;
}): Promise<StepFunAsrResult> {
  const startedAt = Date.now();
  const cfg = getServerConfig();
  const isEn = params.locale === 'en';
  if (!cfg.stepfunApiKey) {
    return {
      ok: false,
      text: '',
      code: 'asr_unconfigured',
      error: isEn ? 'Voice recognition service is not configured.' : '语音识别服务暂未配置',
    };
  }

  const format = resolveSafeAudioFormat(params.contentType);
  if (!format) {
    return {
      ok: false,
      text: '',
      code: 'unsupported_audio_format',
      error: isEn ? 'Unsupported audio format.' : '不支持的音频格式',
    };
  }

  const asrModel = process.env.STEPFUN_ASR_MODEL || 'step-asr';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 15000);

  try {
    const fd = new FormData();
    fd.append('model', asrModel);
    fd.append('response_format', 'json');
    fd.append(
      'file',
      new Blob([new Uint8Array(params.audioBuffer)], { type: format.mimeType }),
      format.filename
    );

    const res = await fetch(`${cfg.stepfunBaseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.stepfunApiKey}`,
      },
      body: fd,
      signal: controller.signal,
    });

    const rawText = await res.text();
    let parsed: { text?: string; error?: { message?: string } } | null = null;
    try {
      parsed = JSON.parse(rawText) as { text?: string; error?: { message?: string } };
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errMsg = String(parsed?.error?.message || rawText || '').toLowerCase();
      if (res.status === 400 && /no speech|empty audio|too short|silence/.test(errMsg)) {
        return {
          ok: true,
          text: '',
          emptySpeech: true,
          durationMs: Date.now() - startedAt,
        };
      }
      return {
        ok: false,
        text: '',
        code: `asr_http_${res.status}`,
        error: isEn
          ? 'Voice recognition failed — please try again or type instead.'
          : '语音识别失败，请重试或直接打字',
        durationMs: Date.now() - startedAt,
      };
    }

    const transcript = String(parsed?.text || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 500);
    return {
      ok: true,
      text: transcript,
      emptySpeech: transcript.length === 0,
      durationMs: Date.now() - startedAt,
    };
  } catch (err: unknown) {
    const isAbort = (err as { name?: string })?.name === 'AbortError';
    return {
      ok: false,
      text: '',
      code: isAbort ? 'asr_timeout' : 'asr_network',
      error: isAbort
        ? isEn
          ? 'Voice recognition timed out — try a shorter clip.'
          : '语音识别超时，请缩短一点再试'
        : isEn
          ? 'Voice recognition is temporarily unavailable.'
          : '语音识别暂时不可用，请稍后重试',
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}


