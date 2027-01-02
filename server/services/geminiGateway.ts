/**
 * Gemini Transport Gateway (Dedicated to Daily AI Coach Chat) + Automatic StepFun Fallback.
 *
 * - Keeps all non-chat features (daily reports, ride reviews, meal parsing, fueling planner,
 *   weekly plans) strictly on StepFun `step-5`.
 * - Routes Daily AI Coach Chat (`generateDailyCoachChatReply`) to Gemini (`gemini-4-helium`
 *   at `thinkingLevel: LOW` by default), optionally via an authenticated edge relay
 *   (`GEMINI_BASE_URL` + `GEMINI_PROXY_SECRET`) for low-latency Mainland China access.
 * - Sends `x-goog-api-key` strictly in headers (never in query params) so keys never hit access logs.
 * - Preserves exact `candidate.content` parts (including `thoughtSignature`) across multi-round
 *   function calls, and silently falls back to `callStepFunChat` on any error or timeout.
 */
import { getServerConfig } from '../config/env.ts';
import { callStepFunChat } from './stepfunGateway.ts';
import type { StepFunToolDef } from '../coach/tools/fuelPantryTools.ts';

export type CoachLlmCallParams = Parameters<typeof callStepFunChat>[0];
export type CoachLlmCallResult = Awaited<ReturnType<typeof callStepFunChat>>;

function sanitizeSchemaForGemini(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeSchemaForGemini);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'additionalProperties' || k === '$schema') continue;
    out[k] = sanitizeSchemaForGemini(v);
  }
  return out;
}

export async function callGeminiChat(
  params: CoachLlmCallParams & {
    thinkingLevel?: 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
    fetchImpl?: typeof fetch;
  }
): Promise<CoachLlmCallResult> {
  const cfg = getServerConfig();
  const model = params.model || cfg.geminiCoachModel || 'gemini-4-helium';
  const apiKey = cfg.geminiApiKey;

  if (!apiKey) {
    return { text: '', model: 'fallback-rule', live: false };
  }

  const fetchFn = params.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 38000);
  const hasTools = Boolean(params.tools && params.tools.length > 0 && params.onToolCall);
  const maxToolRounds = Math.max(0, Math.min(4, params.maxToolRounds ?? 2));
  const thinkingLevel = params.thinkingLevel || cfg.geminiCoachThinkingLevel || 'LOW';
  const toolCallsUsed: string[] = [];

  const functionDeclarations = (params.tools || []).map((t: StepFunToolDef) => ({
    name: t.function.name,
    description: t.function.description || '',
    parameters: sanitizeSchemaForGemini(
      t.function.parameters || { type: 'object', properties: {} }
    ),
  }));

  const endpoint = `${cfg.geminiBaseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  };
  if (cfg.geminiProxySecret) {
    headers['X-Gemini-Proxy-Key'] = cfg.geminiProxySecret;
  }

  const contents: Array<Record<string, unknown>> = [
    { role: 'user', parts: [{ text: params.user }] },
  ];
  let toolsActive = hasTools;

  const postWithRetry = async (payload: Record<string, unknown>): Promise<Response | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetchFn(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        if (resp.ok || (resp.status >= 400 && resp.status < 500 && resp.status !== 429)) {
          return resp;
        }
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 450 + Math.floor(Math.random() * 250)));
        }
      } catch {
        if (controller.signal.aborted || attempt === 1) return null;
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    return null;
  };

  try {
    for (let round = 0; round <= maxToolRounds; round++) {
      const payload: Record<string, unknown> = {
        systemInstruction: { parts: [{ text: params.system }] },
        contents,
        generationConfig: {
          temperature: typeof params.temperature === 'number' ? params.temperature : 0.55,
          // Ensure LOW thinking tokens never starve final JSON output
          maxOutputTokens: Math.max(4096, params.maxTokens ?? 2800),
          thinkingConfig: { thinkingLevel },
        },
      };
      if (toolsActive && round < maxToolRounds && functionDeclarations.length > 0) {
        payload.tools = [{ functionDeclarations }];
      }

      const resp = await postWithRetry(payload);
      if (!resp || !resp.ok) {
        return { text: '', model: 'fallback-rule', live: false };
      }

      const json = (await resp.json()) as {
        candidates?: Array<{
          content?: {
            role?: string;
            parts?: Array<Record<string, unknown>>;
          };
        }>;
      };
      const contentObj = json?.candidates?.[0]?.content;
      const parts = Array.isArray(contentObj?.parts) ? contentObj.parts : [];

      const fnCalls = parts.filter((p) => p && typeof p === 'object' && p.functionCall);
      if (fnCalls.length > 0 && params.onToolCall && round < maxToolRounds) {
        // Push exact candidate.content verbatim to preserve any thoughtSignature
        contents.push(contentObj as Record<string, unknown>);
        const responseParts: Array<Record<string, unknown>> = [];
        for (const fcPart of fnCalls.slice(0, 4)) {
          const fc = fcPart.functionCall as { name?: string; args?: Record<string, unknown> };
          const fnName = String(fc?.name || '');
          const fnArgs =
            fc?.args && typeof fc.args === 'object' && !Array.isArray(fc.args) ? fc.args : {};
          let toolResult: unknown;
          try {
            toolResult = await params.onToolCall(fnName, fnArgs);
            if (fnName) toolCallsUsed.push(fnName);
          } catch (toolErr: any) {
            toolResult = { ok: false, error: toolErr?.message || 'Tool execution error' };
          }
          responseParts.push({
            functionResponse: {
              name: fnName,
              response:
                toolResult && typeof toolResult === 'object' && !Array.isArray(toolResult)
                  ? toolResult
                  : { result: toolResult },
            },
          });
        }
        contents.push({ role: 'user', parts: responseParts });
        continue;
      }

      const text = parts
        .filter((p) => typeof p?.text === 'string' && !p.thought)
        .map((p) => String(p.text))
        .join('')
        .trim();
      const leakedRawToolMarkup = text.includes('<tool_call') || text.includes('<function=');

      if (!text || leakedRawToolMarkup) {
        if (toolsActive || leakedRawToolMarkup) {
          toolsActive = false;
          const retryContents = leakedRawToolMarkup
            ? [
                ...contents,
                {
                  role: 'user',
                  parts: [
                    {
                      text: 'All tool calls are already finished. Output ONLY your final valid JSON response now without any tool markup.',
                    },
                  ],
                },
              ]
            : contents;
          const retryResp = await postWithRetry({
            systemInstruction: { parts: [{ text: params.system }] },
            contents: retryContents,
            generationConfig: {
              temperature: typeof params.temperature === 'number' ? params.temperature : 0.55,
              maxOutputTokens: Math.max(4096, params.maxTokens ?? 2800),
              thinkingConfig: { thinkingLevel },
            },
          });
          if (retryResp && retryResp.ok) {
            const retryJson = (await retryResp.json()) as {
              candidates?: Array<{ content?: { parts?: Array<Record<string, unknown>> } }>;
            };
            const retryParts = retryJson?.candidates?.[0]?.content?.parts || [];
            const retryText = retryParts
              .filter((p) => typeof p?.text === 'string' && !p.thought)
              .map((p) => String(p.text))
              .join('')
              .trim();
            if (
              retryText &&
              !retryText.includes('<tool_call') &&
              !retryText.includes('<function=')
            ) {
              return {
                text: retryText,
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
        text,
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
 * Primary LLM router for Daily AI Coach Chat (`generateDailyCoachChatReply`):
 * - Uses Gemini (`gemini-4-helium` @ `LOW` thinking) when configured.
 * - Silently falls back to StepFun (`step-5`) if Gemini is unavailable, errors, or times out.
 * - All other plugins continue calling `callStepFunChat` directly.
 */
export async function callDailyCoachChatLlm(
  params: CoachLlmCallParams,
  deps?: {
    geminiCaller?: typeof callGeminiChat;
    stepfunCaller?: typeof callStepFunChat;
  }
): Promise<CoachLlmCallResult> {
  const cfg = getServerConfig();
  const runStepfun = deps?.stepfunCaller || callStepFunChat;

  if (cfg.coachChatProvider === 'gemini' && cfg.geminiApiKey) {
    const runGemini = deps?.geminiCaller || callGeminiChat;
    const gemRes = await runGemini({
      ...params,
      // Keep generous timeout for multi-round tool calls over Tokyo edge relay
      timeoutMs: Math.max(38000, params.timeoutMs ?? 38000),
    });
    if (gemRes.live && gemRes.text) {
      return gemRes;
    }
    console.warn(
      `[CoachChatLLM] Gemini (${cfg.geminiCoachModel}) unavailable or empty — falling back to StepFun (${cfg.stepfunModel})`
    );
  }

  return runStepfun(params);
}
