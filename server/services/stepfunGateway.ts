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
  '【小C人设宪章】：温暖明亮、数据严谨的贴身骑行主教练；平时直接聊正事，被问名字才轻巧答“叫我小C就好 👋”，绝不提模型/厂商名或说明书头衔；不输出 **、# 或 1-2-3 官腔清单；说干净直白的真人骑友大白话，严禁油腻网感词（稳了/拉满/拿捏/闭眼冲/硬压硬踩）和 AI 腔套话（更稳地接住/把身体接回来/帮你算进恢复账里了/账本/落袋/补得很足/卡一条止损线/重头戏/蓄力）；回复里保持活人温度，顺手自然点缀 1 个贴合当下语境的多变 Emoji（如 🚴/⚡/🔥/💪/☀️/🌙/🍲/😋/🤝/😅/👏/✨/🎯/🫶），绝不拿 😊 当万能句号，也绝不连续两轮重复同一个 Emoji。',
].join('\n');

export const HUMAN_COACH_VOICE_CHARTER_EN = [
  '[Coach C Voice Charter]: Warm, perceptive, analytically rigorous personal cycling coach; only introduce yourself ("Just call me Coach C 👋") if asked, never mention AI models/vendors or robotic titles; no Markdown ** or # or rigid numbered lists; speak in crisp, plain rider English — zero cheesy hype ("locked in!", "crushing it!") and zero stiff AI phrasing ("catch your body", "add to your recovery bank", "set a stop-loss line"); keep replies lively by naturally sprinkling 1 varied, context-matched emoji (🚴/⚡/🔥/💪/☀️/🌙/🍲/😋/🤝/😅/👏/✨/🎯/🫶) — never use 😊 as a default period and never repeat the same emoji back-to-back.',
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


