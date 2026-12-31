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
import {
  parseFeedbackStimulusEmphasis,
  STIMULUS_EMPHASIS_LABELS,
} from '../engines/goalWorkoutComposer.ts';
import { sanitizeAiCustomWorkout } from '../engines/racePlanEngine.ts';
import { buildLast30DaysAudit, formatAudit30dForPrompt } from '../engines/trainingAudit.ts';
import { detectRideExecutionWins } from '../../src/utils/rideWinsEngine.ts';
import type {
  ActivityRecord,
  AiCustomWorkoutSpec,
  CoachBrainState,
  CoachChatMessage,
  CoachMemoryOp,
  CoachMemoryProfile,
  CustomFoodItem,
  CustomFuelProduct,
  DailyNutritionDashboard,
  FoodItemEstimate,
  GpxSpecialtyRecommendation,
  HexagonReport,
  MealLogEntry,
  MealSlot,
  MicronutrientLogEntry,
  PlanChatMessage,
  PlanRevisionOp,
  PlanStimulusEmphasis,
  RacePlanInput,
  RaceType,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TodayCoachRecommendation,
  TrainingAudit30d,
  TrainingPlan,
  WeekdayTrainingRule,
  WellnessSnapshot,
  Workout,
} from '../../src/types.ts';
import { computeRecoveryCapacityProfile } from '../../src/utils/coachOpeningHook.ts';
import { compileCoachContext } from '../coach/brain/contextCompiler.ts';
import { extractDeterministicMemoryOps } from '../coach/brain/memoryBus.ts';
import { buildFuelPantryPluginMemoryOps } from '../coach/plugins/index.ts';
import {
  createFuelPantryToolRuntime,
  formatFuelPantryBriefLine,
  resolveEffectiveFuelPantry,
  type FuelPantryToolInvocation,
  type StepFunToolDef,
} from '../coach/tools/fuelPantryTools.ts';
import {
  buildPersonalWeekHabitBlueprint,
  detectCalendarCourseExecutionQuery,
  didHaveQualityOnDate,
  formatPersonalHabitBlueprintForPrompt,
  formatUpcoming14dCalendarForPrompt,
  isHighIntensityWorkout,
  isPureAerobicWorkout,
  sanitizeLlmCalendarOps,
  shiftYmdUtc,
  type LlmCalendarOp,
} from '../coach/calendarOps.ts';
import { clampWorkoutsToTimeWindow } from '../coach/brain/arbitration.ts';
import {
  buildMemoryOpsFromLlmActions,
  formatCustomFoodsForPrompt,
  sanitizeLlmDietaryAvoidances,
  sanitizeLlmMicronutrientLogs,
  sanitizeLlmReminderOps,
  sanitizeLlmSaveCustomFood,
  sanitizeLlmStrengthLog,
  type LlmMicronutrientLog,
  type LlmReminderOp,
  type LlmSaveCustomFood,
  type LlmStrengthLog,
} from '../coach/llmActions.ts';
import {
  detectMealLogIntent,
  formatLatestRideDetailForPrompt,
  formatRecoveryCapacityForPrompt,
  inferMealSlotFromText,
  sanitizeMealItems,
  stripMealCommandWrapper,
} from '../engines/coachChat.ts';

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
  const maxToolRounds = Math.max(0, Math.min(3, params.maxToolRounds ?? 2));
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
        temperature: 0.35,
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
      if (!content) {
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

const EN_ONLY_GUARD =
  'IMPORTANT: Respond strictly in natural, idiomatic English using authentic Coggan / Intervals.icu / Zwift / Strava cycling coach terminology. Do NOT output any Chinese characters anywhere in your response.';

const WEEKDAY_EN_LIST = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const STIMULUS_EN_LABEL: Record<string, string> = {
  recovery: 'Active Recovery',
  endurance: 'Aerobic Endurance',
  tempo_threshold: 'Tempo & Threshold',
  vo2_climb: 'VO2max Climb',
  race_stochastic: 'Race Surge',
  mixed_quality: 'Long Mixed Quality',
};

const DIM_EN_LABEL: Record<string, string> = {
  sprint: 'Sprint (≤15s)',
  anaerobic: 'Anaerobic (30s–1m)',
  vo2max: 'VO2max (5m)',
  threshold: 'Threshold (FTP)',
  durability: 'Durability (60m)',
  climbing: 'Climbing (20m W/kg)',
};

const DIM_EN_SHORT: Record<string, string> = {
  sprint: 'Sprint',
  anaerobic: 'Anaerobic',
  vo2max: 'VO2max',
  threshold: 'Threshold',
  durability: 'Durability',
  climbing: 'Climbing',
};

const STIMULUS_EMPHASIS_EN_LABELS: Record<PlanStimulusEmphasis, string> = {
  vo2max: 'VO2max',
  threshold: 'Threshold (FTP)',
  sweetspot: 'Sweet Spot',
  climbing: 'Low-Cadence Climbing',
  anaerobic: 'Anaerobic Capacity',
  sprint: 'Neuromuscular Sprint',
  durability: 'Aerobic Durability',
  recovery: 'Active Recovery',
};

const SLOT_EN: Record<MealSlot, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  ride_fuel: 'On-Bike Fuelling',
  snack: 'Snack',
};

function formatEnAuditSummary(audit?: TrainingAudit30d): string {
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

function formatEnCoachMemory(mem?: CoachMemoryProfile | null): string {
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

function formatGpxProfileForPrompt(gpx?: RacePlanInput['gpxProfile'], locale: 'zh' | 'en' = 'zh'): string {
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

export function fallbackParseEnglishMeal(rawText: string): FoodItemEstimate[] {
  const dict: Array<{ re: RegExp; name: string; portion: string; kcal: number; carbG: number; proteinG: number; fatG: number }> = [
    { re: /\bgels?\b/i, name: 'Energy Gel', portion: '1 packet', kcal: 100, carbG: 25, proteinG: 0, fatG: 0 },
    { re: /sports?\s*drink|electrolyte|mix|gatorade|skrach|maurten/i, name: 'Sports Carb Drink', portion: '1 bottle', kcal: 140, carbG: 35, proteinG: 0, fatG: 0 },
    { re: /bananas?/i, name: 'Banana', portion: '1 medium', kcal: 105, carbG: 27, proteinG: 1, fatG: 0 },
    { re: /eggs?/i, name: 'Egg', portion: '1 large', kcal: 78, carbG: 1, proteinG: 6, fatG: 5 },
    { re: /oatmeal|oats|porridge/i, name: 'Oatmeal', portion: '1 bowl', kcal: 220, carbG: 38, proteinG: 8, fatG: 4 },
    { re: /\brice\b/i, name: 'Cooked Rice', portion: '1 bowl', kcal: 230, carbG: 50, proteinG: 4, fatG: 1 },
    { re: /chicken(\s*breast)?/i, name: 'Chicken Breast', portion: '150g', kcal: 185, carbG: 0, proteinG: 35, fatG: 4 },
    { re: /salmon|tuna|shrimp|fish/i, name: 'Fish / Seafood', portion: '150g', kcal: 210, carbG: 0, proteinG: 30, fatG: 9 },
    { re: /beef|steak/i, name: 'Lean Beef', portion: '150g', kcal: 240, carbG: 0, proteinG: 32, fatG: 11 },
    { re: /pasta|spaghetti|noodles?|ramen/i, name: 'Pasta / Noodles', portion: '1 bowl', kcal: 380, carbG: 68, proteinG: 12, fatG: 6 },
    { re: /bagel|toast|bread|muffin/i, name: 'Bagel / Toast', portion: '1 serving', kcal: 240, carbG: 46, proteinG: 8, fatG: 3 },
    { re: /sweet\s*potato|potato/i, name: 'Potato', portion: '1 medium', kcal: 160, carbG: 37, proteinG: 3, fatG: 0 },
    { re: /protein\s*shake|whey|scoop/i, name: 'Whey Protein', portion: '1 scoop', kcal: 120, carbG: 3, proteinG: 24, fatG: 1 },
    { re: /yogurt|milk|latte/i, name: 'Milk / Yogurt / Latte', portion: '1 cup', kcal: 145, carbG: 12, proteinG: 9, fatG: 6 },
    { re: /coffee|americano|espresso/i, name: 'Black Coffee', portion: '1 cup', kcal: 10, carbG: 1, proteinG: 0, fatG: 0 },
    { re: /avocado/i, name: 'Avocado', portion: '1/2 fruit', kcal: 120, carbG: 6, proteinG: 1, fatG: 11 },
    { re: /salad|veggies?|vegetables?|broccoli|greens/i, name: 'Mixed Vegetables', portion: '1 serving', kcal: 65, carbG: 9, proteinG: 3, fatG: 2 },
  ];
  const clauses = rawText
    .split(/[,;\n+]+|\band\b/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: FoodItemEstimate[] = [];
  for (const cl of clauses) {
    const qtyM = cl.match(/(\d+(?:\.\d+)?)\s*(?:x|×|\s|$)/);
    const mult = qtyM ? Math.min(10, Math.max(0.25, parseFloat(qtyM[1]))) : /half/i.test(cl) ? 0.5 : 1;
    const hit = dict.find((d) => d.re.test(cl));
    if (hit) {
      out.push({
        name: hit.name,
        portion: mult !== 1 ? `${mult} × ${hit.portion}` : hit.portion,
        kcal: Math.round(hit.kcal * mult),
        carbG: Math.round(hit.carbG * mult),
        proteinG: Math.round(hit.proteinG * mult),
        fatG: Math.round(hit.fatG * mult),
        source: 'fallback',
      });
    }
  }
  if (out.length === 0) {
    out.push({
      name: rawText.trim().slice(0, 24) || 'Meal',
      portion: '1 serving',
      kcal: 350,
      carbG: 42,
      proteinG: 18,
      fatG: 11,
      source: 'fallback',
    });
  }
  return out;
}

export async function generateRaceCoachBrief(
  plan: TrainingPlan,
  audit30d?: TrainingAudit30d,
  locale: 'zh' | 'en' = 'zh',
  customFuelPantry?: CustomFuelProduct[] | null
): Promise<{ text: string; model: string; live: boolean; toolCallsUsed?: string[] }> {
  const isEn = locale === 'en';
  const effectivePantry = resolveEffectiveFuelPantry(customFuelPantry, null, locale);
  const pantryRuntime = createFuelPantryToolRuntime({
    pantry: effectivePantry,
    ftp: plan.input.ftp,
    weightKg: plan.input.weightKg,
    locale,
    allowWrite: false,
  });
  const pantryLine =
    effectivePantry.length > 0 ? formatFuelPantryBriefLine(effectivePantry, locale) : '';
  const phaseSummary = plan.phases
    .map((p) => (isEn ? `${p.phase} (${p.weeks}w)` : `${p.label}(${p.weeks}周)：${p.focus}`))
    .join(isEn ? ', ' : '；');
  const longDays = plan.days.filter((d) => d.nutrition.longRideRuleApplied).length;
  const matchedLibraryNames = plan.days
    .filter((d) => d.workout && d.workout.source !== 'CyclingHub AI')
    .slice(0, 6)
    .map((d) => `${d.date} "${d.workout!.name}" (${Math.round(d.workout!.duration_seconds / 60)}m)`)
    .join(isEn ? ', ' : '、');
  const isWeeklyFree = plan.input.goalMode === 'weekly_free';
  const isImp = plan.input.goalMode === 'improvement';
  const gpxText = formatGpxProfileForPrompt(plan.input.gpxProfile, locale);

  if (isEn) {
    if (isWeeklyFree) {
      const resFreeEn = await callStepFunChat({
        system: `You are CyclingHub's cycling coach. The rider chose a flexible 1-week plan (7 days, no race pressure). Write 2–3 crisp English sentences (50–85 words) covering intensity balance, endurance/recovery spacing, and hydration/fuelling. ${EN_ONLY_GUARD}`,
        user: [
          `Weekly theme: ${plan.input.raceName} (${plan.input.weeklyHours}h, focus: ${plan.input.weeklyFocus || 'balanced'})`,
          `Athlete: FTP ${plan.input.ftp}W, weight ${plan.input.weightKg}kg`,
          formatEnAuditSummary(audit30d),
          plan.input.coachNotes ? `Athlete notes: ${plan.input.coachNotes}` : '',
          matchedLibraryNames ? `Core workouts: ${matchedLibraryNames}` : '',
          pantryLine,
        ]
          .filter(Boolean)
          .join('\n'),
        tools: pantryRuntime.tools,
        onToolCall: pantryRuntime.execute,
      });
      if (resFreeEn.live && resFreeEn.text) return resFreeEn;
      return {
        text: `This 7-day flexible block schedules ${plan.days.filter((d) => d.workout && d.dayType !== 'rest').length} rides (~${plan.input.weeklyHours}h) with at least 48h separating quality sessions to protect freshness. Swap any day to recovery or rest whenever fatigue or schedule demands shift.`,
        model: 'rule-coach-fallback',
        live: false,
      };
    }

    const userPromptEn = [
      isImp
        ? `Mode: Limiter Improvement | Focus: ${plan.input.raceName} (target: ${DIM_EN_SHORT[plan.input.targetLimiter || 'threshold'] || 'Threshold'}, ${plan.totalWeeks} weeks, re-test ${plan.input.raceDate}).`
        : `Mode: Event / Segment Prep | Goal: ${plan.input.raceName} (${plan.input.raceDate}), ${plan.input.distanceKm} km, +${plan.input.elevationM} m.`,
      `Athlete: FTP ${plan.input.ftp}W, weight ${plan.input.weightKg}kg (${(plan.input.ftp / plan.input.weightKg).toFixed(2)} W/kg), ${plan.input.weeklyHours} h/wk, weekend group ride: ${plan.input.weekendHardRide ? 'Yes (replace, never stack)' : 'No'}.`,
      formatEnAuditSummary(audit30d),
      gpxText,
      `Phases (${plan.totalWeeks}w): ${phaseSummary}.`,
      plan.input.coachNotes ? `Athlete constraints: ${plan.input.coachNotes}` : '',
      matchedLibraryNames ? `Key workouts scheduled: ${matchedLibraryNames}.` : '',
      `Long rides (>=3h fuelling rule): ${longDays} days.`,
      pantryLine,
      'Give 3 concise English bullet points (130–190 words total): 1) Key periodization priorities referencing 90d baseline, limiters, and GPX climbs if present; 2) Hard/easy recovery discipline (max 2 quality sessions, replace rather than stack group rides); 3) Fuelling (kJ-based, 60–90 g/h carbs on long rides) and taper execution. Do not fabricate metrics.',
    ]
      .filter(Boolean)
      .join('\n');

    const resEn = await callStepFunChat({
      system: `You are a senior CyclingHub power-based cycling coach following Coggan / Intervals.icu methodology: continuous power windows, max two quality sessions per week (replace rather than stack), and kJ-matched carbohydrate fuelling. ${EN_ONLY_GUARD}`,
      user: userPromptEn,
      tools: pantryRuntime.tools,
      onToolCall: pantryRuntime.execute,
    });
    if (resEn.live && resEn.text) return resEn;
    return {
      text: `1) Periodization Focus: Build toward ${plan.input.raceName} (${plan.input.distanceKm}km / +${plan.input.elevationM}m) across ${plan.phases.map((p) => p.phase).join(' → ')}, sharpening sustainable threshold power and late-ride durability.\n2) Load Discipline: Cap quality sessions at 2 per week. If an outdoor group ride delivers a hard effort, swap out a mid-week interval rather than stacking fatigue.\n3) Fuelling & Taper: On 3h+ endurance rides, match real kJ output and practice 60–90 g/h carb intake; cut volume in the final 7 days while keeping short openers for sharpness.`,
      model: 'rule-coach-fallback',
      live: false,
    };
  }

  if (isWeeklyFree) {
    const resFree = await callStepFunChat({
      system:
        '你是 CyclingHub 骑行私教。车手选择了【本周自由排课】（只排 1 周 7 天灵活训练，无长期备赛负担）。请用 2–3 句清爽的中文（90–140 字）说明本周课表的强度节奏、长骑与休息日的搭配逻辑以及补水补碳提醒。',
      user: [
        `本周主题：${plan.input.raceName}（每周 ${plan.input.weeklyHours}h，侧重 ${plan.input.weeklyFocus || 'balanced'}）`,
        `车手参数：FTP ${plan.input.ftp}W，体重 ${plan.input.weightKg}kg`,
        audit30d ? formatAudit30dForPrompt(audit30d) : '',
        plan.input.coachNotes ? `车手诉求：${plan.input.coachNotes}` : '',
        matchedLibraryNames ? `本周核心课表：${matchedLibraryNames}` : '',
        pantryLine,
      ]
        .filter(Boolean)
        .join('\n'),
      tools: pantryRuntime.tools,
      onToolCall: pantryRuntime.execute,
    });
    if (resFree.live && resFree.text) return resFree;
    return {
      text: `本周按「自由训练」为你排定 ${plan.days.filter((d) => d.workout && d.dayType !== 'rest').length} 节骑行课（预计约 ${plan.input.weeklyHours}h）：高强度质量课之间已自动留足 ≥48h 恢复窗口，避免背靠背透支；若临时加班或体感疲惫，随时在下方点选单日「降阶恢复 / 改休息」或直接告诉我重排。`,
      model: 'rule-coach-fallback',
      live: false,
    };
  }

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
    pantryLine,
    plan.dynamicAdjustmentAlert ? `近期动态调课提醒：${plan.dynamicAdjustmentAlert.suggestedAction}` : '',
    '请先结合用户【近 90 天训练量趋势、六维强弱项短板】以及（若有）【GPX 路书各爬坡分段的坡度与预计耗时】，用 3 条简明中文要点（总共 210–290 字）给出：1) 基于近 90 天底盘与短板/GPX 地形的核心周期发力点（优先点名上面已匹配出的具体课程名称，若有 GPX 路书请明确点出关键坡段里程与应对策略）；2) 周末长骑/团练与周中质量课的恢复平衡纪律（最多两次质量刺激不叠加）；3) 营养补碳与减量/复测周执行要点。语气专业克制，不要编造未提供的数据。',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system:
      '你是 CyclingHub 资深功率训练学骑行教练，遵循连续时间窗分析、两质量刺激不叠加、长骑按实做功 kJ 补给原则。回答精炼、专业、直接可执行。',
    user: userPrompt,
    tools: pantryRuntime.tools,
    onToolCall: pantryRuntime.execute,
  });

  if (res.live && res.text) return res;

  // Deterministic high-quality fallback
  return {
    text: `1) 核心发力点：${plan.input.raceName}（${plan.input.distanceKm}km / ${plan.input.elevationM}m）优先围绕 ${plan.phases.map((p) => p.label).join('→')} 递进，重点打磨可持续阈值与后程抗衰减。\n2) 负荷纪律：每周严格保持最多 2 次质量刺激，若周末外骑/团练出现明显高强度做功块，请直接替换而非叠加周中质量课。\n3) 补给与减量：≥3 小时耐力日按实做功 kJ 补足热量，训练中提前适应 60–90g/h 碳水；赛前 7 天减量保锋，保留短激活即可。`,
    model: 'rule-coach-fallback',
    live: false,
  };
}

export async function generateHexagonCoachAdvice(
  report: HexagonReport,
  locale: 'zh' | 'en' = 'zh'
): Promise<{ text: string; model: string; live: boolean }> {
  if (locale === 'en') {
    const dimLinesEn = report.dimensions
      .map((d) => `${DIM_EN_SHORT[d.key] || d.key}: ${d.rawValue}${d.rawUnit} (P${d.percentile})`)
      .join('; ');
    const strengthEn = DIM_EN_LABEL[report.strength.key] || report.strength.key;
    const limiterEn = DIM_EN_LABEL[report.limiter.key] || report.limiter.key;
    const resEn = await callStepFunChat({
      system: `You are a CyclingHub power-based cycling coach. Write a crisp 60–95 word English diagnosis covering the rider's top strength and a 4-week actionable plan to raise their #1 limiter. Never fabricate metrics. ${EN_ONLY_GUARD}`,
      user: `Archetype: ${report.riderTypeEn || 'All-Rounder'} (overall P${report.overallPercentile}). Axes: ${dimLinesEn}. Strength: ${strengthEn}; #1 Limiter: ${limiterEn}.`,
    });
    if (resEn.live && resEn.text) return resEn;
    return {
      text: `Your ${strengthEn} stands out (P${report.strength.percentile}), defining your ${report.riderTypeEn || 'All-Rounder'} profile. Your #1 limiter right now is ${limiterEn} (P${report.limiter.percentile}). Over the next 4 weeks, schedule 1 targeted session per week from the recommended workouts below alongside 1 steady endurance ride to build your aerobic floor.`,
      model: 'rule-coach-fallback',
      live: false,
    };
  }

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

export async function generateRiduckOneLiner(
  summary: {
    name: string;
    npWatts: number;
    intensityFactor: number;
    tss: number;
    workKj: number;
    stimulusClass: string;
    blockSummary: string;
  },
  locale: 'zh' | 'en' = 'zh'
): Promise<{ text: string; model: string; live: boolean }> {
  if (locale === 'en') {
    const stimEn = STIMULUS_EN_LABEL[summary.stimulusClass] || summary.stimulusClass;
    const resEn = await callStepFunChat({
      system: `You are a cycling coach writing a single crisp Strava ride note (max 16 words, no quotes, no emojis). ${EN_ONLY_GUARD}`,
      user: `Ride "${summary.name}": NP ${summary.npWatts}W, IF ${summary.intensityFactor}, TSS ${summary.tss}, ${summary.workKj} kJ, stimulus ${stimEn}, efforts ${summary.blockSummary || 'steady aerobic'}.`,
      maxTokens: 2400,
      timeoutMs: 20000,
    });
    if (resEn.live && resEn.text) return resEn;
    return {
      text:
        summary.intensityFactor >= 0.85
          ? 'Solid quality session — refuel carbs well and keep tomorrow easy Z1.'
          : 'Steady aerobic miles in the bank, building durable base fitness.',
      model: 'rule-coach-fallback',
      live: false,
    };
  }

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

export interface ParseMealAiResult {
  items: FoodItemEstimate[];
  aiNote: string;
  micronutrients: LlmMicronutrientLog[];
  saveCustomFood: LlmSaveCustomFood | null;
  live: boolean;
}

/**
 * Parse free-form meal description into structured food items, macros, tracked micronutrients,
 * and optional save-as-custom-food/combo action using StepFun AI, with a deterministic fallback.
 */
export async function parseMealWithAi(
  rawText: string,
  slot: MealSlot,
  locale: 'zh' | 'en' = 'zh',
  customFoods?: CustomFoodItem[]
): Promise<ParseMealAiResult> {
  const isEn = locale === 'en';
  const customFoodsPrompt = formatCustomFoodsForPrompt(customFoods, locale);
  const res = await callStepFunChat({
    system: isEn
      ? `You are a sports nutrition estimator for cyclists. Output ONLY a strictly valid JSON object (no markdown fences, no extra prose).
Format: {"items":[{"name":"Food name","portion":"serving size","kcal":integer,"carbG":integer,"proteinG":integer,"fatG":integer}],"micronutrients":[{"key":"sodium|iron|magnesium|vitamin_d|creatine|caffeine","amountText":"e.g. 5g or 1 cap"}],"saveCustomFood":null|{"name":"Combo name","unit":"set","kcal":integer,"carbG":integer,"proteinG":integer,"fatG":integer,"linkedMicronutrients":[{"key":"iron","amountText":"1 cap"}]},"note":"One concise coaching note (max 14 words)"}.
Rules:
- Put zero-calorie tracked micronutrients (sodium/electrolytes, iron, magnesium, vitamin_d/calcium, creatine, caffeine) in "micronutrients" (only those 6 keys) rather than "items"; caloric foods/supplements (e.g. fish oil ~20kcal/2g fat, meals, gels) go in "items". "items" may be [] if only zero-calorie micronutrients were taken.
- Set "saveCustomFood" ONLY if the rider asks to save/store/bundle this meal or supplement stack into their food library / combo / preset (any wording); otherwise null.
${EN_ONLY_GUARD}`
      : `你是精准的中国运动营养估算师（熟悉中餐、外卖、便利店、补剂及骑行运动补给）。只输出严格合法的 JSON 对象，不要输出任何额外解释或 markdown 代码块。
格式：{"items":[{"name":"食物名","portion":"份量","kcal":整数,"carbG":整数,"proteinG":整数,"fatG":整数}],"micronutrients":[{"key":"sodium|iron|magnesium|vitamin_d|creatine|caffeine","amountText":"如1粒/5g/200mg"}],"saveCustomFood":null|{"name":"简洁套餐名","unit":"份","kcal":整数,"carbG":整数,"proteinG":整数,"fatG":整数,"linkedMicronutrients":[{"key":"iron","amountText":"1粒"}]},"note":"一句不超过22字的简短饮食评价"}。
规则：
1. 估算贴近中国常见份量（如1碗熟米饭约230kcal/50g碳水，1条能量胶约100kcal/25g碳水，1个水煮蛋约78kcal/6g蛋白，2粒鱼油约20kcal/2g脂肪）。
2. 6项可追踪微量元素（sodium钠/电解质、iron铁、magnesium镁、vitamin_d维D/D3/钙、creatine肌酸、caffeine咖啡因）写入 micronutrients（仅限这6个key）；零热量纯补剂放 micronutrients 不放 items，含热量食物/鱼油放 items。若全是零热量补剂，items 可为 []。
3. 仅当用户表达了想把这顿饭/补剂搭配存进食物库、保存为套餐/固定搭配/常用组合（不限措辞）时填写 saveCustomFood（连同关联的 linkedMicronutrients），否则填 null。`,
    user: [
      isEn ? `Meal slot: ${SLOT_EN[slot]}` : `餐次：${SLOT_ZH[slot]}`,
      customFoodsPrompt,
      isEn ? `Entry: ${rawText.trim()}` : `用户记录：${rawText.trim()}`,
    ]
      .filter(Boolean)
      .join('\n'),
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
        const items: FoodItemEstimate[] = Array.isArray(parsed.items)
          ? parsed.items
              .map((x: any) => ({
                name: String(x.name || (isEn ? 'Food item' : '食物')).slice(0, 32),
                portion: String(x.portion || (isEn ? '1 serving' : '1份')).slice(0, 22),
                kcal: Math.max(0, Math.round(Number(x.kcal) || 0)),
                carbG: Math.max(0, Math.round(Number(x.carbG) || 0)),
                proteinG: Math.max(0, Math.round(Number(x.proteinG) || 0)),
                fatG: Math.max(0, Math.round(Number(x.fatG) || 0)),
                source: 'ai' as const,
              }))
              .filter(
                (x: FoodItemEstimate) =>
                  x.kcal > 0 || x.carbG > 0 || x.proteinG > 0 || x.fatG > 0
              )
          : [];
        const micronutrients = sanitizeLlmMicronutrientLogs(parsed.micronutrients, locale);
        const saveCustomFood = sanitizeLlmSaveCustomFood(parsed.saveCustomFood, locale);
        if (items.length > 0 || micronutrients.length > 0 || saveCustomFood) {
          return {
            items,
            aiNote: typeof parsed.note === 'string' ? parsed.note.trim().slice(0, 96) : '',
            micronutrients,
            saveCustomFood,
            live: true,
          };
        }
      }
    } catch {
      // fall through to deterministic parser
    }
  }

  if (isEn) {
    return {
      items: fallbackParseEnglishMeal(rawText),
      aiNote: 'Estimated using standard cycling nutrition references',
      micronutrients: [],
      saveCustomFood: null,
      live: false,
    };
  }
  const fallbackItems = fallbackParseChineseMeal(rawText);
  return {
    items: fallbackItems,
    aiNote: '已按常见中餐与运动补给标准完成估算',
    micronutrients: [],
    saveCustomFood: null,
    live: false,
  };
}

/**
 * Flexible AI nutrition coach combining real-time clock window, whether today's ride is ALREADY completed
 * vs still planned, goal (fat_loss / maintain / performance), eaten macros, tomorrow's schedule, and user question.
 */
/**
 * Parses and cleanly strips the optional `<<<MEMORY_JSON>>>...` trailer emitted by AI Nutritionist
 * when the rider states a durable dietary preference, restriction, fueling quirk, or weight goal.
 */
export function parseAndStripNutritionMemoryTrailer(rawText: string): {
  text: string;
  memoryOps: CoachMemoryOp[];
} {
  const raw = String(rawText || '');
  const markerRe = /\n?\s*<<<\s*MEMORY_JSON\s*>>>\s*/i;
  const match = raw.match(markerRe);
  if (!match || match.index === undefined) {
    return { text: raw.trim(), memoryOps: [] };
  }
  const cleanText = raw.slice(0, match.index).trim();
  const tail = raw
    .slice(match.index + match[0].length)
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const memoryOps: CoachMemoryOp[] = [];
  if (tail) {
    try {
      const parsed = JSON.parse(tail);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list.slice(0, 3)) {
        if (!item || typeof item !== 'object') continue;
        const summaryZh = String((item as any).summaryZh || (item as any).summary || '').trim().slice(0, 120);
        const summaryEn = String((item as any).summaryEn || summaryZh).trim().slice(0, 120);
        if (summaryZh.length < 3) continue;
        const rawKey = String((item as any).key || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
        const safeKey =
          rawKey && (rawKey.startsWith('diet.') || rawKey.startsWith('goal.'))
            ? rawKey.slice(0, 48)
            : `diet.custom_${Math.abs(
                Array.from(summaryZh).reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)
              ).toString(36)}`;
        const rawCat = String((item as any).category || '');
        const category: 'diet_micronutrient' | 'goal' = rawCat === 'goal' ? 'goal' : 'diet_micronutrient';
        memoryOps.push({
          op: 'upsert_fact',
          key: safeKey,
          category,
          summaryZh,
          summaryEn,
          confidence: 'confirmed',
          sourcePlugin: 'plugin:nutrition',
        });
      }
    } catch {
      // Malformed trailer JSON: still strip trailer cleanly so UI never sees raw JSON!
    }
  }
  return { text: cleanText, memoryOps };
}

export async function generateNutritionAiAdvice(params: {
  dashboard: DailyNutritionDashboard;
  weightKg: number;
  ftp: number;
  gender?: 'M' | 'F';
  question?: string;
  tomorrowWorkoutSummary?: string | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  activities?: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
  locale?: 'zh' | 'en';
}): Promise<{
  text: string;
  model: string;
  live: boolean;
  memoryOps?: CoachMemoryOp[];
  updatedFuelPantry?: CustomFuelProduct[];
  toolCallsUsed?: string[];
}> {
  const {
    dashboard,
    weightKg,
    ftp,
    gender,
    question,
    tomorrowWorkoutSummary,
    coachMemory,
    coachBrain,
    customFuelPantry,
    activities = [],
    wellnessRecent,
    nutritionLogs,
    micronutrientLogs,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const b = dashboard.budget;
  const safeW = Math.max(40, Math.min(120, Number(weightKg) || 60));

  const brainCtx = compileCoachContext({
    surface: 'nutrition_advice',
    todayYmd: dashboard.date,
    ftp,
    weightKg: safeW,
    gender,
    activities,
    wellnessRecent,
    nutritionLogs,
    micronutrientLogs,
    todayDashboard: dashboard,
    customFuelPantry,
    coachMemory,
    coachBrain,
    userText: `${question || ''} ${tomorrowWorkoutSummary || ''} ${dashboard.plannedWorkoutTitle || ''}`,
    todayPlannedTitle: dashboard.plannedWorkoutTitle || null,
    locale,
  });

  const effectivePantry = resolveEffectiveFuelPantry(
    customFuelPantry,
    brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
    locale
  );
  const pantryRuntime = createFuelPantryToolRuntime({
    pantry: effectivePantry,
    ftp,
    weightKg: safeW,
    locale,
    allowWrite: true,
  });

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
  const timePeriodEn =
    hour < 10
      ? 'morning'
      : hour < 14
        ? 'midday'
        : hour < 17
          ? 'afternoon'
          : hour < 21
            ? 'evening / dinner'
            : 'late night / pre-sleep';

  const hasCompletedRide = dashboard.dayActivities.length > 0;
  // Comfortable single-meal ceiling scaled to rider body weight (e.g. 50kg -> ~550-750 kcal dinner, 70kg -> ~700-950 kcal)
  const dinnerComfortLow = Math.round((safeW * 11) / 50) * 50;
  const dinnerComfortHigh = Math.round((safeW * 15) / 50) * 50;
  const dinnerProteinG = Math.round(safeW * 0.7);
  const dinnerCarbG = Math.round(safeW * 1.6);

  if (isEn) {
    const rideStatusEn = hasCompletedRide
      ? `[TODAY'S RIDE ALREADY COMPLETED — DO NOT give pre-ride or on-bike g/h fuelling tips unless asked!] Completed ${dashboard.dayActivities
          .map(
            (a) =>
              `"${a.name}" ${Math.round(a.movingSec / 60)} min / ${a.workKj} kJ${
                a.npWatts ? ` / NP ${Math.round(a.npWatts)}W` : ''
              }${a.countsAsQuality ? ' (quality)' : ' (aerobic)'}`
          )
          .join('; ')}`
      : dashboard.plannedRideEstimate
        ? `[Planned ride still pending] "${dashboard.plannedRideEstimate.title}" (~${dashboard.plannedRideEstimate.durationMin} min / ~${dashboard.plannedRideEstimate.kj} kJ, ${dashboard.plannedRideEstimate.included ? 'included in budget' : 'not yet added to budget'})`
        : dashboard.plannedWorkoutTitle || b.trainingKj > 0
          ? `[Planned ride pending] ${dashboard.plannedWorkoutTitle || 'Scheduled session'} (~${b.trainingKj} kJ)`
          : '[Rest / Recovery Day — no riding burn]';
    const mealLinesEn =
      dashboard.meals.length > 0
        ? dashboard.meals
            .map(
              (m) =>
                `- ${SLOT_EN[m.slot]}: ${m.rawText} (${m.totalKcal} kcal | C ${m.carbG}g P ${m.proteinG}g F ${m.fatG}g)`
            )
            .join('\n')
        : 'No meals logged yet';
    const customFoodNamesEn = (dashboard.customFoods || [])
      .slice(0, 8)
      .map((f) => `${f.name} (${f.kcal}kcal/${f.unit})`)
      .join(', ');
    const goalEn = b.goal === 'fat_loss' ? 'Fat Loss' : b.goal === 'performance' ? 'Performance / Fueling' : 'Maintenance';

    const resEn = await callStepFunChat({
      system: [
        'You are CyclingHub’s practical sports nutritionist: direct, zero fluff, familiar with everyday meals and endurance fuelling.',
        'Hard rules:',
        '1. Do NOT parrot back the dashboard target/consumed/remaining numbers verbatim.',
        '2. If today’s ride is ALREADY COMPLETED, never suggest pre-ride meals or on-bike g/h intake (unless the athlete asks to review it).',
        '3. Strictly honor ALL user dietary restrictions, allergies, intolerances, eating-scene constraints, and body-comp goals listed in the Coach Brain brief — NEVER recommend allergens or disliked foods!',
        `4. Respect time of day and digestion: in the evening with a large apparent deficit (>1000 kcal), assume earlier meals or gels were missed; recommend one comfortable recovery meal (~${dinnerComfortLow}–${dinnerComfortHigh} kcal), or a light 200–350 kcal snack after 21:30.`,
        `5. Keep your response to 60–110 words in 2–3 short paragraphs with concrete foods and portions. ${EN_ONLY_GUARD}`,
        ...(question?.trim()
          ? [
              '6. ONLY if the athlete’s current message expresses a DURABLE personal dietary preference, allergy/intolerance, fueling sensitivity, eating-lifestyle constraint, or weight goal (NOT a one-off meal question), append on a final new line: <<<MEMORY_JSON>>>{"key":"diet.custom_short_slug","category":"diet_micronutrient","summaryZh":"简短中文偏好","summaryEn":"Concise English preference"}. Otherwise omit the marker completely.',
            ]
          : []),
      ].join('\n'),
      user: [
        isToday ? `Time: ${dashboard.date} ${hhmm} (${timePeriodEn})` : `Date: ${dashboard.date}`,
        `Athlete: ${safeW}kg, FTP ${ftp}W | Goal: ${goalEn} (${b.deltaKcal >= 0 ? `+${b.deltaKcal}` : b.deltaKcal} kcal)`,
        brainCtx.promptBriefEn,
        `Ride status: ${rideStatusEn}`,
        tomorrowWorkoutSummary ? `Tomorrow: ${tomorrowWorkoutSummary}` : 'Tomorrow: No hard session scheduled',
        `Logged meals:\n${mealLinesEn}`,
        customFoodNamesEn ? `Saved staple foods: ${customFoodNamesEn}` : '',
        question?.trim()
          ? `Athlete question: ${question.trim()}`
          : 'Give the single most practical assessment and exact next meal suggestion.',
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 1600,
      timeoutMs: 18000,
      reasoningEffort: 'low',
      tools: pantryRuntime.tools,
      onToolCall: pantryRuntime.execute,
    });
    if (resEn.live && resEn.text) {
      const parsedEn = parseAndStripNutritionMemoryTrailer(resEn.text);
      const mergedOps = [
        ...(parsedEn.memoryOps || []),
        ...(pantryRuntime.wasMutated() ? buildFuelPantryPluginMemoryOps(pantryRuntime.getPantry()) : []),
      ];
      return {
        text: parsedEn.text,
        model: resEn.model,
        live: true,
        ...(mergedOps.length > 0 ? { memoryOps: mergedOps } : {}),
        ...(pantryRuntime.wasMutated() ? { updatedFuelPantry: pantryRuntime.getPantry() } : {}),
        ...(resEn.toolCallsUsed?.length ? { toolCallsUsed: resEn.toolCallsUsed } : {}),
      };
    }

    const remKcal = dashboard.remaining.kcal;
    const isEvening = isToday && hour >= 18;
    const isLateNight = isToday && hour >= 21;
    if (hasCompletedRide) {
      const rideLabel =
        dashboard.dayActivities.length === 1
          ? `"${dashboard.dayActivities[0].name}" (${b.trainingKj} kJ)`
          : `${dashboard.dayActivities.length} rides (${b.trainingKj} kJ total)`;
      if (isLateNight) {
        return {
          text: `${rideLabel} is done. Since it's late, skip trying to cram leftover calories before bed — heavy food will hurt sleep and HRV.\nIf genuinely hungry, have a cup of milk or Greek yogurt (~15g protein) with half a banana, then refuel carbs normally at breakfast.`,
          model: 'rule-nutrition-fallback',
          live: false,
        };
      }
      if (isEvening && remKcal > 1000) {
        return {
          text: `${rideLabel} is done. The large remaining number likely reflects unlogged earlier meals or gels — don't force an oversized dinner.\nAim for a comfortable recovery plate (~${dinnerComfortLow}–${dinnerComfortHigh} kcal): a bowl of rice or pasta (~${dinnerCarbG}g carbs), 150g lean fish/chicken/beef (~${dinnerProteinG}g protein), and cooked greens.`,
          model: 'rule-nutrition-fallback',
          live: false,
        };
      }
      if (remKcal < -150) {
        return {
          text: `${rideLabel} is done and your glycogen refuel is well covered (${Math.abs(remKcal)} kcal over target is fine after training). Stick to water, keep dinner light on oil and salt, and sleep well.`,
          model: 'rule-nutrition-fallback',
          live: false,
        };
      }
      return {
        text: `${rideLabel} is done — focus the next meal on glycogen and muscle repair: ~${Math.max(45, Math.min(100, dashboard.remaining.carbG))}g easy-digesting carbs (rice, pasta, or potato), ~${Math.max(25, Math.min(42, dashboard.remaining.proteinG))}g lean protein (150g chicken/fish/lean beef), and vegetables with light oil.`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (remKcal < -150) {
      return {
        text: `Intake is slightly above target (${Math.abs(remKcal)} kcal). No stress on a single day — keep the rest of the evening to water or light veggies and resume your usual rhythm tomorrow.`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (isEvening && remKcal > 1000) {
      return {
        text: `Rather than forcing a huge late meal, aim for a calm ~${dinnerComfortLow}–${dinnerComfortHigh} kcal dinner (grains/rice, 150g lean protein, and two fists of greens) so digestion and sleep stay light.`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    return {
      text: `Prioritize ~${Math.max(25, Math.min(42, dashboard.remaining.proteinG))}g lean protein (150g chicken, shrimp, or lean beef) plus ~${Math.max(40, Math.min(85, dashboard.remaining.carbG))}g clean carbs and vegetables.${dashboard.plannedWorkoutTitle ? ` Leave 1.5–2h before "${dashboard.plannedWorkoutTitle}" and keep pre-ride fat/fiber low.` : ''}`,
      model: 'rule-nutrition-fallback',
      live: false,
    };
  }

  const rideStatusLine = hasCompletedRide
    ? `【今日骑行已完成（绝对禁止再讲今天课前吃什么或骑行中每小时补多少碳水！）】已完成 ${dashboard.dayActivities
        .map(
          (a) =>
            `「${a.name}」${Math.round(a.movingSec / 60)}分钟 / 做功 ${a.workKj} kJ${
              a.npWatts ? ` / NP ${Math.round(a.npWatts)}W` : ''
            }${a.countsAsQuality ? '（高强度质量刺激）' : '（有氧耐力）'}`
        )
        .join('；')}`
    : dashboard.plannedRideEstimate
      ? `【今日尚有待执行骑行（暂未骑完，${
          dashboard.plannedRideEstimate.included
            ? '车手已手动开启待骑预演计入预算'
            : '当前热量预算仅按日常基础计算、暂未预支骑行消耗，骑完同步后自动叠加'
        }）】「${dashboard.plannedRideEstimate.title}」（约 ${dashboard.plannedRideEstimate.durationMin} 分钟 / 预计 ${dashboard.plannedRideEstimate.kj} kJ）`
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

  const systemPrompt = [
    '你是 CyclingHub 随身运动营养师，说话像懂功率训练的真人私教：一针见血、零废话、贴合中国家常餐与外卖场景，绝不输出 Markdown 星号（**）。',
    '硬性禁令与专业营养法则（必须严格执行）：',
    '1. 【严禁复读面板数字】界面上方已展示目标热量、已吃热量、剩余热量和碳蛋脂余量，绝对不要写“今日已摄入 X kcal，距离目标还剩 Y kcal”这种抄面板的废话！',
    '2. 【严禁马后炮】当训练状态标注【今日骑行已完成】时，车手今天已经骑完下车了！绝对禁止再写“课前 2–3h 吃多少碳水”或“骑行中建议 60–90g/h”（除非用户主动追问晚课安排或复盘今天骑中补给）。',
    '3. 【遵守个人饮食禁忌、时间生物钟、晚课禁咖啡因与胃容量常识】必须最高优先级遵守下方【用户饮食禁忌、偏好与个性化营养诉求】与【主私教大脑】仲裁指令，严禁推荐车手忌口或过敏食材（如乳糖不耐忌纯牛奶、痛风忌老火汤内脏、外卖党给外卖可点菜品）；若车手是 19:00–21:00 晚课党，务必拆成「17:00 左右易消化碳水加餐 + 晚课严禁咖啡因胶/黑咖啡护睡眠 + 21:00 收工后按体重给低脂快吸收恢复餐」；若明早有阈值/VO2 质量课，今晚严禁完全断碳（必须垫够肝糖原）；若出现衣服白盐渍/高盐汗必给定量补钠(400–800mg/h)，半夜小腿发紧必给镁/深绿叶菜实操。',
    '4. 若当前已是晚间（17:30 后）且账面剩余缺口很大（> 1000 kcal），按车手体重给舒适恢复餐（单餐 ' +
      `${dinnerComfortLow}–${dinnerComfortHigh} kcal），别勉强塞两千大卡撑胃。`,
    '5. 说话自然通俗，严禁使用“硬压/硬踩/硬顶/硬塞/硬扛”等生硬别扭词汇；回答控制在 110–210 字，最多分 2–3 个清晰短段，每句都是可直接执行的食物克重或时间节点，不提及任何模型名。',
    ...(question?.trim()
      ? [
          '6. 【长期饮食偏好记录】仅当车手本次提问中明确表达了长期有效的饮食禁忌/过敏、口味偏好、补给肠胃耐受、就餐环境（如外卖/食堂/轻断食）或体重目标时（注意：一次性偶发提问如“今晚清汤火锅怎么点”不要记！），请在回复正文结束后另起一行输出：<<<MEMORY_JSON>>>{"key":"diet.custom_short_slug","category":"diet_micronutrient","summaryZh":"15-35字精炼记忆","summaryEn":"Concise English note"}；无长期偏好则绝不要输出该标记。',
        ]
      : []),
  ].join('\n');

  const userPrompt = [
    isToday
      ? `当前北京时间：${dashboard.date} ${hhmm}（${timePeriodZh}）`
      : `查看日期：${dashboard.date}`,
    `车手参数：体重 ${safeW}kg，FTP ${ftp}W｜营养目标：${b.goalLabel}（${b.deltaKcal >= 0 ? `+${b.deltaKcal}` : b.deltaKcal} kcal）`,
    brainCtx.promptBriefZh,
    `今日训练状态：${rideStatusLine}`,
    tomorrowWorkoutSummary
      ? `明日排课：${tomorrowWorkoutSummary}`
      : '明日排课：暂无高强度排课（常规恢复/自由安排）',
    `账面汇总（仅供参考，切勿原样复读）：目标 ${b.targetKcal} kcal（碳${b.carbTargetG}g[${b.carbGPerKg}g/kg]/蛋${b.proteinTargetG}g[${b.proteinGPerKg ?? (b.proteinTargetG / safeW).toFixed(1)}g/kg]/脂${b.fatTargetG}g[${b.fatGPerKg ?? (b.fatTargetG / safeW).toFixed(1)}g/kg]${b.macroStrategyZh ? `｜${b.macroStrategyZh}` : ''}），已录入 ${dashboard.consumed.kcal} kcal（碳${dashboard.consumed.carbG}g/蛋${dashboard.consumed.proteinG}g/脂${dashboard.consumed.fatG}g），账面差值 ${dashboard.remaining.kcal} kcal（碳${dashboard.remaining.carbG}g/蛋${dashboard.remaining.proteinG}g）`,
    `已录餐食：\n${mealLines}`,
    customFoodNames ? `车手常备食物表：${customFoodNames}` : '',
    question?.trim()
      ? `车手提问：${question.trim()}\n请直接回答车手全部问题（含生物钟分餐/禁咖啡因/微量元素电解质等），给出贴合其体重的具体食物与份量。`
      : '请直接给出当下最实用的饮食诊断与下一餐具体吃法（直接说重点和菜品份量，不要复读账面数字，不要讲已过时段的废话）。',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 2400,
    timeoutMs: 24000,
    reasoningEffort: 'low',
    tools: pantryRuntime.tools,
    onToolCall: pantryRuntime.execute,
  });

  if (res.live && res.text) {
    const parsedZh = parseAndStripNutritionMemoryTrailer(res.text);
    const mergedOps = [
      ...(parsedZh.memoryOps || []),
      ...(pantryRuntime.wasMutated() ? buildFuelPantryPluginMemoryOps(pantryRuntime.getPantry()) : []),
    ];
    return {
      text: sanitizeRideReviewText(parsedZh.text),
      model: res.model,
      live: true,
      ...(mergedOps.length > 0 ? { memoryOps: mergedOps } : {}),
      ...(pantryRuntime.wasMutated() ? { updatedFuelPantry: pantryRuntime.getPantry() } : {}),
      ...(res.toolCallsUsed?.length ? { toolCallsUsed: res.toolCallsUsed } : {}),
    };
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
        text: `${rideSummary}已完成。现在已到夜间临睡前，即便账面还有较大余量（若白天正餐或骑中胶/饮料没录全可忽略），也别在睡前勉强补一顿大餐以免拖累睡眠与 HRV。\n若确实饿，喝一杯温牛奶/无糖酸奶（约 15g 蛋白）配半根香蕉即可；明早起床正常吃够碳水与鸡蛋${tomorrowWorkoutSummary ? `，为明日${tomorrowWorkoutSummary}备好糖原` : ''}。`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (isEvening && remKcal > 1000) {
      return {
        text: `${rideSummary}已完成。今晚账面缺口较大，大概率白天正餐或骑中补给没记全；哪怕真吃得少，晚餐也别勉强把全天缺口全吃下去撑胃。\n今晚吃一顿舒服的骑后恢复餐即可（约 ${dinnerComfortLow}–${dinnerComfortHigh} kcal）：1 碗米饭或面条（约 ${dinnerCarbG}g 碳水）+ 150g 清蒸鱼虾/鸡胸/瘦牛肉（约 ${dinnerProteinG}g 蛋白）+ 清炒绿叶菜${tomorrowWorkoutSummary ? `；明日有${tomorrowWorkoutSummary}，明早课前记得先垫 30–50g 快碳` : '，吃完早点休息排酸'}。`,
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

export const CURRENT_AI_REVIEW_VERSION = 3;

export function sanitizeRideReviewText(raw: string): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/^\s*#{1,4}\s*/gm, '')
    .replace(/^\s*\d+[.)、]\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Single-ride concise coaching review powered by StepFun step-5.
 * - Calibrated to THIS rider's personal recovery capacity (CTL / Form% / ACWR / 90d volume / wellness).
 * - Aware of indoor trainer (Zwift) rides, intentional Z2 rides, and historical vs recent rides.
 * - Concise 3-line scannable coach voice (90–145 zh chars / 55–90 en words), zero markdown asterisks.
 * - Strictly sends only aggregated summary metrics & work-blocks (NEVER raw 1Hz streams).
 */
export async function generateSingleRideAiReview(params: {
  activity: ActivityRecord;
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  recent7dTss?: number;
  allActivities?: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  sameDayCalendarSummary?: string | null;
  nextDayCalendarSummary?: string | null;
  todayYmd?: string;
  locale?: 'zh' | 'en';
}): Promise<{ text: string; model: string; live: boolean; toolCallsUsed?: string[] }> {
  const {
    activity: a,
    ftp,
    weightKg,
    gender,
    recent7dTss,
    allActivities,
    wellnessRecent,
    coachMemory,
    coachBrain,
    customFuelPantry,
    sameDayCalendarSummary,
    nextDayCalendarSummary,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const todayYmd = params.todayYmd || new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const safeFtp = Math.max(80, Number(ftp) || 200);
  const safeW = Math.max(40, Number(weightKg) || 60);
  const brainCtx = compileCoachContext({
    surface: 'ride_review',
    todayYmd,
    ftp: safeFtp,
    weightKg: safeW,
    gender,
    activities: allActivities && allActivities.length > 0 ? allActivities : [a],
    wellnessRecent,
    customFuelPantry,
    coachMemory,
    coachBrain,
    focusActivity: a,
    locale,
  });
  const pantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      locale
    ),
    ftp: safeFtp,
    weightKg: safeW,
    locale,
    allowWrite: false,
  });
  const avgWatts = Number(a.avgWatts || 0);
  const npWatts = Number(a.npWatts || 0);
  const movingSec = Math.max(0, Number(a.movingSec || 0));
  const durMin = Math.round(movingSec / 60);
  const distanceKm = Number(a.distanceKm || 0);
  const elevationM = Number(a.elevationM || 0);
  const workKj = Number(a.workKj || 0);
  const intensityFactor = Number(a.intensityFactor || (npWatts > 0 ? npWatts / safeFtp : 0));
  const tss = Number(a.tss || 0);
  const avgHr = a.avgHr ? Number(a.avgHr) : null;
  const workBlocks = Array.isArray(a.workBlocks) ? a.workBlocks.slice(0, 10) : [];

  const isIndoorTrainer =
    a.sportType === 'VirtualRide' ||
    /zwift|rouvy|mywhoosh|bkool|onelap|tacx|wahoo|trainer|骑行台|室内|迈金|顽鹿/i.test(a.name || '');
  const isSteadyEndurance = !a.countsAsQuality && intensityFactor > 0 && intensityFactor < 0.78;
  const ageDays = (() => {
    const t1 = Date.parse(`${todayYmd}T00:00:00Z`);
    const t2 = Date.parse(`${(a.date || '').slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(t1) && Number.isFinite(t2) ? Math.round((t1 - t2) / 86_400_000) : 0;
  })();
  const isHistorical = ageDays >= 3;

  const rawRecovery =
    allActivities && allActivities.length > 0
      ? computeRecoveryCapacityProfile(allActivities, todayYmd, safeFtp)
      : null;
  const recovery = rawRecovery
    ? {
        ...rawRecovery,
        load: {
          ...rawRecovery.load,
          ctl: brainCtx.dossier.baselines.ctl,
          atl: brainCtx.dossier.baselines.atl,
          tsb: brainCtx.dossier.baselines.tsb,
          formPct:
            brainCtx.dossier.baselines.ctl >= 5
              ? Math.round((brainCtx.dossier.baselines.tsb / brainCtx.dossier.baselines.ctl) * 100)
              : rawRecovery.load.formPct,
          acwr:
            brainCtx.dossier.baselines.ctl >= 5
              ? Math.round((brainCtx.dossier.baselines.atl / brainCtx.dossier.baselines.ctl) * 100) / 100
              : rawRecovery.load.acwr,
        },
      }
    : null;
  const recoveryContext = recovery
    ? formatRecoveryCapacityForPrompt(recovery, wellnessRecent, locale)
    : recent7dTss
      ? isEn
        ? `7d TSS: ~${recent7dTss}`
        : `近7天累计 TSS 约 ${recent7dTss}`
      : '';

  const vi = avgWatts > 0 && npWatts > 0 ? (npWatts / avgWatts).toFixed(2) : null;
  const ef = avgHr && avgHr > 60 && npWatts > 0 ? (npWatts / avgHr).toFixed(2) : null;
  const rideWins = detectRideExecutionWins(a, allActivities && allActivities.length > 0 ? allActivities : [a], safeFtp);
  const winsPromptEn =
    rideWins.wins.length > 0
      ? `EARNED EXECUTION WINS TO AMPLIFY (celebrate the top win specifically in Verdict!): ${rideWins.wins
          .map((w) => `${w.badgeEn} — ${w.praiseEn}`)
          .join(' | ')}`
      : '';
  const winsPromptZh =
    rideWins.wins.length > 0
      ? `本场实测高光（定调或观察行必须拿着数字重点放大肯定，给足情绪价值！）：${rideWins.wins
          .map((w) => `【${w.badgeZh}】${w.praiseZh}`)
          .join('；')}`
      : '';

  const blockLines =
    workBlocks.length > 0
      ? workBlocks
          .map(
            (b, i) =>
              `${i + 1}. [${
                isEn
                  ? b?.placement === 'fresh'
                    ? 'Early'
                    : b?.placement === 'mid'
                      ? 'Mid'
                      : 'Late'
                  : b?.placement === 'fresh'
                    ? '前程'
                    : b?.placement === 'mid'
                      ? '中程'
                      : '后程'
              }] ${Math.max(1, Math.round(Number(b?.durationSec || 0) / 60))}m @ ${Math.round(Number(b?.avgWatts || 0))}W (${Math.round(Number(b?.pctFtp || 0))}%FTP${b?.avgHr ? `, HR ${Math.round(Number(b.avgHr))}` : ''}${b?.avgCadence ? `, ${Math.round(Number(b.avgCadence))}rpm` : ''}${!isIndoorTrainer && b?.elevationGainM && Number(b.elevationGainM) >= 15 ? `, +${Math.round(Number(b.elevationGainM))}m` : ''})`
          )
          .join('\n')
      : '';

  const zoneSummary =
    a.zoneSeconds && typeof a.zoneSeconds === 'object'
      ? Object.entries(a.zoneSeconds)
          .filter(([, sec]) => Number(sec) >= 60)
          .map(([z, sec]) => `${z} ${Math.round(Number(sec) / 60)}m`)
          .join(' · ')
      : '';

  const contextFlagsEn = [
    isIndoorTrainer
      ? '- Ride environment: INDOOR TRAINER (Zwift/virtual). Ignore virtual elevation completely — never mention climbing stimulus!'
      : `- Ride environment: Outdoor (${distanceKm} km, +${elevationM} m).`,
    isSteadyEndurance
      ? '- Session intent: Intentional steady Z1–Z2 aerobic ride. Judge it as an aerobic ride; NEVER lecture why it lacked sprints, VO2max, or threshold!'
      : '',
    isHistorical
      ? `- Timing: Historical ride (${ageDays} days ago, today is ${todayYmd}). Frame "Next:" as training takeaway or what to keep/adjust next time — NEVER say "rest tomorrow" or "eat within 2 hours"!`
      : `- Timing: Recent ride (${ageDays <= 0 ? 'today' : `${ageDays}d ago`}). Calibrate recovery strictly to THIS rider’s fitness/CTL & Form% (never prescribe 24–48h rest for an easy Z2 ride!).`,
  ]
    .filter(Boolean)
    .join('\n');

  const contextFlagsZh = [
    isIndoorTrainer
      ? '- 环境：室内骑行台 / Zwift 虚拟路线。严禁点评虚拟爬升高度或“不构成爬坡刺激”！'
      : `- 环境：室外骑行（${distanceKm} km，爬升 +${elevationM} m）。`,
    isSteadyEndurance
      ? '- 课表性质：这是一节明确的有氧耐力 / 恢复课。按有氧课的标准点评即可，严禁废话“未练到阈值/VO2/冲刺”！'
      : '',
    isHistorical
      ? `- 时间背景：这是 ${ageDays} 天前的历史记录（今天是 ${todayYmd}）。第 3 条给“这场的底盘贡献 / 下次同类课怎么优化”，严禁说“明天休息”或“两小时内进食”！`
      : `- 时间背景：近期刚完成（${ageDays <= 0 ? '今天' : `${ageDays}天前`}）。恢复建议必须严格匹配该车手自身 CTL / 恢复底盘：轻松 Z2 课绝不要机械建议休 24–48h！`,
  ]
    .filter(Boolean)
    .join('\n');

  if (isEn) {
    const resEn = await callStepFunChat({
      system: [
        'You are a sharp, human cycling coach who knows the athlete well. Zero fluff, zero textbook lecturing, zero defensive disclaimers about missing sensors.',
        'Format strictly as 3 short plain-text lines (55–90 words total, NO markdown ** or #, NO numbered prefixes):',
        'Verdict: <1 warm, proud, data-specific sentence amplifying what the rider genuinely executed well or broke through relative to their fitness>',
        'Key read: <1 crisp sentence on the single most useful execution signal (power hold, VI, HR drift if present, or blocks — never complain about missing RPE/splits)>',
        'Next: <1 crisp, fitness-calibrated takeaway or next-step cue>',
        EN_ONLY_GUARD,
      ].join('\n'),
      user: [
        `Ride: "${a.name || 'Ride'}" (${a.date || ''})`,
        contextFlagsEn,
        sameDayCalendarSummary ? `Calendar on this ride date: ${sameDayCalendarSummary}` : '',
        nextDayCalendarSummary ? `Next day calendar: ${nextDayCalendarSummary}` : '',
        `Athlete: FTP ${safeFtp}W, ${safeW}kg (${(safeFtp / safeW).toFixed(2)} W/kg)`,
        recoveryContext,
        winsPromptEn,
        brainCtx.biomech?.directiveEn ? `CRITICAL BIOMECHANICS ALERT: ${brainCtx.biomech.directiveEn}` : '',
        brainCtx.promptBriefEn,
        `Core: ${durMin}m, ${workKj} kJ${!isIndoorTrainer ? `, ${distanceKm}km, +${elevationM}m` : ''}`,
        npWatts > 0
          ? `Power: Avg ${Math.round(avgWatts)}W / NP ${Math.round(npWatts)}W${vi ? ` (VI ${vi})` : ''}, IF ${intensityFactor.toFixed(2)}, TSS ${Math.round(tss)}${avgHr ? `, Avg HR ${avgHr}bpm` : ''}${a.avgCadence ? `, Avg Cadence ${Math.round(a.avgCadence)}rpm` : ''}${typeof a.avgLrBalance === 'number' ? `, L/R Balance ${a.avgLrBalance}%` : ''}${ef ? `, EF ${ef}` : ''}${a.decouplingPct !== null && a.decouplingPct !== undefined ? `, Pw:Hr decoupling ${a.decouplingPct}%` : ''}`
          : `No power meter${avgHr ? `, Avg HR ${avgHr}bpm` : ''}`,
        zoneSummary ? `Zones: ${zoneSummary}` : '',
        a.subjectiveFeel || typeof a.rpe === 'number'
          ? `Rider subjective check-in: ${a.subjectiveFeel === 'fresh' ? 'Legs Fresh' : a.subjectiveFeel === 'heavy' ? 'Legs Heavy' : a.subjectiveFeel === 'normal' ? 'Legs Solid' : ''}${typeof a.rpe === 'number' ? ` (RPE ${a.rpe}/10)` : ''}`.trim()
          : '',
        blockLines ? `Work blocks:\n${blockLines}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 1600,
      timeoutMs: 22000,
      reasoningEffort: 'low',
      tools: pantryRuntime.tools,
      onToolCall: pantryRuntime.execute,
    });
    if (resEn.live && resEn.text) {
      return { ...resEn, text: sanitizeRideReviewText(resEn.text) };
    }

    const verdictEn = a.countsAsQuality
      ? `Solid quality session (${Math.round(tss)} TSS, IF ${intensityFactor.toFixed(2)}) with ${workBlocks.length} key work blocks.`
      : `Clean ${durMin}m aerobic base ride (${workKj} kJ, IF ${intensityFactor.toFixed(2)}), right on target for building durability.`;
    const readEn =
      a.decouplingPct !== null && a.decouplingPct !== undefined
        ? Math.abs(Number(a.decouplingPct)) <= 5
          ? `Pw:Hr decoupling stayed at ${a.decouplingPct}% — smooth pacing and strong aerobic stability.`
          : `Pw:Hr decoupling reached ${a.decouplingPct}% late on; start fuelling carbs and fluids earlier next time.`
        : vi && Number(vi) <= 1.05
          ? `VI ${vi} shows rock-steady power control throughout.`
          : vi && Number(vi) > 1.12
            ? `VI ${vi} reflects punchy surging — higher glycogen cost than average watts imply.`
            : `Even, controlled pacing throughout the session.`;
    const nextEn = isHistorical
      ? !avgHr && isSteadyEndurance
        ? `Good aerobic bank — wearing a HR strap on future ${durMin}m Z2 rides will let us track aerobic drift over time.`
        : `Good block in the bank; carry this execution consistency into your next similar session.`
      : a.countsAsQuality && recovery?.readinessZone === 'high_fatigue'
        ? `Fatigue is elevated vs your CTL — keep tomorrow easy Z1 or rest, and refuel ~${workKj} kJ.`
        : a.countsAsQuality
          ? `Avoid stacking another Z4/Z5 day within 48h; steady Z2 tomorrow is fine if legs feel light, and refuel ~${workKj} kJ.`
          : `Low recovery cost for your base — eat normally around the ~${workKj} kJ burn and you’re ready for quality work or steady miles tomorrow.`;
    return {
      text: `Verdict: ${verdictEn}\nKey read: ${readEn}\nNext: ${nextEn}`,
      model: 'rule-coach-fallback',
      live: false,
    };
  }

  const userPrompt = [
    `骑行名称：「${a.name || '骑行记录'}」（日期 ${a.date || ''}）`,
    contextFlagsZh,
    sameDayCalendarSummary ? `当天日历安排：${sameDayCalendarSummary}` : '',
    nextDayCalendarSummary ? `次日日历安排：${nextDayCalendarSummary}` : '次日日历安排：暂无排课',
    `车手参数：FTP ${safeFtp}W，体重 ${safeW}kg（${(safeFtp / safeW).toFixed(2)} W/kg）`,
    recoveryContext,
    winsPromptZh,
    brainCtx.biomech?.directiveZh ? `🚨【最高优先级生物力学与护膝预警（必须在观察与衔接行点破！）】：${brainCtx.biomech.directiveZh}` : '',
    brainCtx.promptBriefZh,
    `核心指标：${durMin} 分钟，做功 ${workKj} kJ${!isIndoorTrainer ? `，${distanceKm} km，爬升 +${elevationM} m` : ''}`,
    npWatts > 0
      ? `功率与负荷：均功 ${Math.round(avgWatts)}W / NP ${Math.round(npWatts)}W${vi ? ` (VI ${vi})` : ''}，IF ${intensityFactor.toFixed(2)}，TSS ${Math.round(tss)}${avgHr ? `，均心率 ${avgHr}bpm` : ''}${a.avgCadence ? `，均踏频 ${Math.round(a.avgCadence)}rpm` : ''}${typeof a.avgLrBalance === 'number' ? `，左右平衡 ${a.avgLrBalance}%` : ''}${ef ? `，EF ${ef}` : ''}${a.decouplingPct !== null && a.decouplingPct !== undefined ? `，解耦 ${a.decouplingPct}%` : ''}`
      : `无功率计${avgHr ? `，均心率 ${avgHr}bpm` : ''}`,
    zoneSummary ? `区间分布：${zoneSummary}` : '',
    a.subjectiveFeel || typeof a.rpe === 'number'
      ? `车手主观体感打卡：${a.subjectiveFeel === 'fresh' ? '体感轻松' : a.subjectiveFeel === 'heavy' ? '体感偏累' : a.subjectiveFeel === 'normal' ? '体感刚好' : ''}${typeof a.rpe === 'number' ? `（RPE ${a.rpe}/10）` : ''}`
      : '',
    blockLines ? `做功块（全部）：\n${blockLines}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: [
      '你是懂车手、说自然大白话的真人骑行教练。绝不写啰嗦八股文，绝不输出 Markdown 星号（**）或标题符（#），绝不抱怨“缺少体感/踏频/左右平衡数据”，绝不对着有氧 Z2 课说教“没练到冲刺/阈值”，绝不对室内骑行台点评虚拟爬升。',
      '【语言与事实 3 条硬标准（必须全部做到）】：',
      '1. 【说人话，整段禁出现“硬”字】：除动作名“硬拉”外，整段文字禁止出现任何“硬”字（如硬压/硬踩/硬顶/硬熬/硬扛/硬排/硬撑），也禁用“后程一沉”“踩变形”“阈值密度”等生造词！用骑友一听就懂的大白话，如“后程腿酸、转速往下掉时，退一两挡把踏频拉回 90 转左右，别挂重齿比死蹬”。',
      '2. 【提历史趋势必带时间范围】：只要提到“阈值偏少”“有氧底盘厚”等历史结论，必须明确写出时间范围（如“近 90 天阈值时间只占 2%”），绝不无头无尾丢一句“阈值不足”！',
      '3. 【严格结合当天与次日日历】：若提供了【当天日历安排】，定调行对照当天排课评价完成度（未提供则不要提“自由骑”）；衔接行严格对照【次日日历安排】给建议（次日有排课就评那节课，暂无排课就如实建议，绝不凭空编造明天课表）。',
      '4. 【放大高光，给足真凭实据的情绪价值】：不要当冷冰冰的挑刺机器！只要上方识别出【本场实测高光】（如刷新近 90 天功率新高、间歇零掉瓦/后组反超、有氧稳态控功定力强、同瓦心率更低、后程顶住），必须在“定调”或“观察”中拿着具体数字大声肯定车手做得漂亮的地方，让车手感受到汗水没白流。',
      '如果下方出现【生物力学与护膝预警】，绝不能只夸瓦数稳住，必须在肯定意志力后，在“观察”行精准点破踏频与左右平衡隐患，并在“衔接”行给出通俗的退挡提踏频护膝建议。',
      '严格只输出 3 行纯文本，总字数严格控制在 **90–140 个中文字符（绝不超过 150 字）**：',
      '定调：<1 简短句>',
      '观察：<1 简短句>',
      '衔接：<1 简短句>',
    ].join('\n'),
    user: userPrompt,
    maxTokens: 1600,
    timeoutMs: 22000,
    reasoningEffort: 'low',
    tools: pantryRuntime.tools,
    onToolCall: pantryRuntime.execute,
  });

  if (res.live && res.text) {
    return { ...res, text: sanitizeRideReviewText(res.text) };
  }

  const verdictZh = a.countsAsQuality
    ? `扎实的质量课（${Math.round(tss)} TSS、IF ${intensityFactor.toFixed(2)}），完成了 ${workBlocks.length} 组有效高强度做功。`
    : `很干净的一节 ${durMin} 分钟有氧底座课（${workKj} kJ、IF ${intensityFactor.toFixed(2)}），稳稳攒了耐力银行。`;
  const readZh =
    a.decouplingPct !== null && a.decouplingPct !== undefined
      ? Math.abs(Number(a.decouplingPct)) <= 5
        ? `后半程功率心率解耦仅 ${a.decouplingPct}%，配速和有氧抗衰减都很稳。`
        : `后半程解耦到 ${a.decouplingPct}%，下次长骑早点补水电解质与碳水（60–75g/h）。`
      : vi && Number(vi) <= 1.05
        ? `VI ${vi} 控功几乎锁死，整场节奏非常均匀。`
        : vi && Number(vi) > 1.12
          ? `VI ${vi} 变速拉扯较多，实际糖原消耗比均功看起来更高。`
          : `整场输出平稳，执行到位。`;
  const nextZh = isHistorical
    ? !avgHr && isSteadyEndurance
      ? `有氧底盘积累很稳；下次同类 ${durMin} 分钟 Z2 顺手戴心率带，就能一起盯解耦变化。`
      : `这场节奏控制得很好，后续同类课保持这个执行精度即可。`
    : a.countsAsQuality && recovery?.readinessZone === 'high_fatigue'
      ? `当前相对你底盘疲劳偏高，明天轻松 Z1 或全休，记得补足约 ${workKj} kcal 碳水与蛋白。`
      : a.countsAsQuality
        ? `48h 内不叠加第二场 Z4/Z5，明天按状态接 Z2 有氧没问题，今天补足约 ${workKj} kcal 碳水。`
        : `对你底盘来说恢复代价很低，正常吃够 ~${workKj} kcal 消耗，明天可直接上质量课或继续有氧。`;

  return {
    text: `定调：${verdictZh}\n观察：${readZh}\n衔接：${nextZh}`,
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
  gender?: 'M' | 'F';
  recentActivities: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  activePlan?: TrainingPlan | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  audit?: TrainingAudit30d;
  gpxRecommendations?: GpxSpecialtyRecommendation[];
  locale?: 'zh' | 'en';
}): Promise<{
  reply: string;
  extractedPatch: Partial<RacePlanInput>;
  patchSummary: string[];
  suggestedReplies: string[];
  stage: 'diagnose_and_align' | 'blueprint_ready';
  readyToGenerate: boolean;
  recommendGpxUpload?: boolean;
}> {
  const isEn = params.locale === 'en';
  const todayChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = todayChina.toISOString().slice(0, 10);
  const weekdayZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][todayChina.getUTCDay()];
  const weekdayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][todayChina.getUTCDay()];

  const userTurnsAll = params.messages.filter((m) => m.role === 'user');
  const latestUserForBrain = userTurnsAll[userTurnsAll.length - 1]?.content || '';
  const brainCtx = compileCoachContext({
    surface: 'plan_intake',
    todayYmd,
    ftp: params.ftp,
    weightKg: params.weightKg,
    gender: params.gender,
    activities: params.recentActivities,
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
    customFuelPantry: params.customFuelPantry,
    coachMemory: params.coachMemory,
    coachBrain: params.coachBrain,
    userText: latestUserForBrain,
    locale: isEn ? 'en' : 'zh',
  });
  const intakePantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      params.customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      isEn ? 'en' : 'zh'
    ),
    ftp: params.ftp,
    weightKg: params.weightKg,
    locale: isEn ? 'en' : 'zh',
    allowWrite: false,
  });

  const gpx = params.currentInput.gpxProfile || null;
  const audit90 = params.audit || buildLast30DaysAudit(params.recentActivities, params.ftp, params.weightKg);
  const auditPromptText = isEn ? formatEnAuditSummary(audit90) : formatAudit30dForPrompt(audit90);
  const gpxPromptText = formatGpxProfileForPrompt(gpx, isEn ? 'en' : 'zh');
  const gpxRecText =
    params.gpxRecommendations && params.gpxRecommendations.length > 0
      ? [
          isEn
            ? '[Matched GPX Specialty Workouts (reference in blueprint)]'
            : '【系统已为该 GPX 路书匹配好的专项候选课程（策略确认后在课程概括中优先点名推荐）】',
          ...params.gpxRecommendations.map((r, i) =>
            isEn
              ? `  ${i + 1}. "${r.workout.name}" (${Math.round(r.workout.duration_seconds / 60)}m, NP ${Math.round(r.workout.normalized_power_pct * 100)}% FTP)`
              : `  ${i + 1}. [${r.badge}]「${r.workout.name}」（${Math.round(r.workout.duration_seconds / 60)}m，NP ${Math.round(
                  r.workout.normalized_power_pct * 100
                )}%FTP）— ${r.reason}`
          ),
        ].join('\n')
      : '';

  const userTurns = params.messages.filter((m) => m.role === 'user');
  const latestUser = userTurns[userTurns.length - 1]?.content || '';
  const explicitlyAbandonRace =
    /不比赛|放弃路书|取消比赛|不跑这场|改回纯短板|改成个人提升|no race|skip race|cancel race|drop gpx/i.test(
      latestUser
    );
  const explicitNoRace =
    /没有比赛|没比赛|无比赛|暂无比赛|近期没赛事|不参加比赛|不跑比赛|no upcoming race|no event/i.test(
      latestUser
    );
  const isPureInitialRoadbookAsk =
    Boolean(gpx) &&
    userTurns.length <= 1 &&
    !/冲站台|冲成绩|PB|稳健完赛|控瓦|每周\s*\d|月\s*\d+日|周[一二三四五六日天]|工作日|课程概括|podium|pacing|\b\d+\s*h\/?w|\bhours?\b/i.test(
      latestUser
    );

  const historyLines = params.messages
    .slice(-10)
    .map((m) =>
      isEn
        ? `${m.role === 'user' ? 'Athlete' : 'Coach'}: ${m.content.trim()}`
        : `${m.role === 'user' ? '车手' : 'AI教练'}：${m.content.trim()}`
    )
    .join('\n');

  const systemPrompt = isEn
    ? [
        'You are a senior CyclingHub power-based AI cycling coach supporting 3 clear training modes:',
        '1. goalMode="weekly_free" (1-week flexible schedule): when the athlete just wants this week planned without a multi-week commitment. Extract weeklyFocus (balanced|endurance|climbing|threshold|recovery), hours & available days, give a crisp 7-day summary, and set stage="blueprint_ready", readyToGenerate=true.',
        '2. goalMode="improvement" (4–8 week limiter focus): focus on durationWeeks (4–8) and targetLimiter tied to the 90d profile; set readyToGenerate=true.',
        '3. goalMode="race" (segment PR / event prep):',
        '   - If hasGpx=false: gently recommend uploading the route .GPX file (for climb gradients, pacing, and 1:1 simulation) and set recommendGpxUpload=true; still set readyToGenerate=true if basic distance/elevation are clear.',
        '   - If hasGpx=true: on turn 1 use stage="diagnose_and_align", readyToGenerate=false to break down the key climbs, link to 90d strengths/limiters, and align aggressive PB vs steady pacing. Once aligned, use stage="blueprint_ready", readyToGenerate=true.',
        'Keep GPX active (goalMode="race") unless explicitly dropped. Cap hard quality at 2/week (allow back-to-back weekend block only when requested or habitual). Never fabricate metrics.',
        `Output ONLY strictly valid JSON (no markdown fences): {"stage":"diagnose_and_align | blueprint_ready","reply":"Concise English reply (70-140 words)","suggestedReplies":["2-3 short English quick replies"],"recommendGpxUpload":true|false,"extractedPatch":{"goalMode":"weekly_free|improvement|race","weeklyFocus":"balanced|endurance|climbing|threshold|recovery","targetLimiter":"sprint|anaerobic|vo2max|threshold|durability|climbing","durationWeeks":1..16,"raceName":"string","raceDate":"YYYY-MM-DD","raceType":"climb|gran_fondo|lake_endurance|criterium","distanceKm":number,"elevationM":number,"weeklyHours":3..25,"availableDays":[1..7],"strengthDays":[1..7],"weekendHardRide":boolean,"allowBackToBack":boolean,"coachNotes":"constraints only"},"patchSummary":["short English update labels"],"readyToGenerate":true|false}. ${EN_ONLY_GUARD}`,
      ].join('\n')
    : [
    '你是 CyclingHub 资深功率训练学 AI 教练，支持三种清晰、无负担的训练规划流派：',
    '1. 【goalMode="weekly_free" · 自由训练派（只排这一周 7 天）】：当车手只想安排这一周/本周的训练、不想绑长期周期时，保持轻松自由！直接提取本周可练星期、总时长和偏好（`weeklyFocus`: balanced|endurance|climbing|threshold|recovery），立即输出简明本周安排概括并将 `stage="blueprint_ready", readyToGenerate=true`（绝不追问比赛日期！）。',
    '2. 【goalMode="improvement" · 长期主义短板提升（4–8 周）】：当车手想系统补强某项能力短板时，聚焦 `durationWeeks`（4/6/8 周）与 `targetLimiter`，结合 90 天六维评估给出简洁阶段规划，`readyToGenerate=true`。',
    '3. 【goalMode="race" · 刷赛段 PR / 赛事备赛】：',
    '   - 若车手尚未上传 GPX（hasGpx=false）：在给出针对性策略的同时，**必须温和推荐车手上传该赛段或比赛的 `.GPX` 路书文件**（说明上传后可自动拆解坡度、预计爬升耗时与低踏频需求，匹配更精准的专项课与 1:1 模拟），并将 `recommendGpxUpload=true`；若车手已说明基本距离/爬升或想直接排，也可将 `readyToGenerate=true` 不强行卡住。',
    '   - 若车手刚上传 GPX（hasGpx=true）：先在步骤 1（`stage="diagnose_and_align", readyToGenerate=false`）拆解路书关键坡段/耗时 + 结合 90 天短板诊断 + 确认冲 PB 还是稳健完赛策略；车手确认策略后进入步骤 2（`stage="blueprint_ready", readyToGenerate=true`）给出阶段课程概括。',
    '硬性禁令与训练学底线：',
    '- 只要已上传 GPX（hasGpx=true），除非车手明确说“不跑这场/改自由排本周”，否则必须保持 `goalMode="race"`！',
    '- 不同目标必须有明确差异化训练抓手：长爬坡重低踏频坐姿阈值与爬坡耐力、绕圈赛重 30/15s 与 40/20s 出弯拉扯（绝不建议 3h 慢骑）、格兰芬多/环湖重低漂移耐力与后程抗衰减；减量保锋周严控赛前最后 72h（D-2 休补碳、D-1 仅 40m 开腿）。',
    '- **优先读取并尊重车手近 90 天骑行作息与时长分布偏好**（见下方【近 90 天个人骑行作息与时长分布偏好】）：若车手平时是“周中主力型”（如周中骑得多、周末只轻骑 1h）或“周末双日长骑型”（如周中每次 2h、周末两天合计 7–10h），在车手未主动要求改时间前，默认沿用其 90 天真实可骑日与周时长习惯，并在回复中自然点明已贴合其日常周中/周末节奏！',
    '- **严格服从下方【主私教大脑】画像诊断与全局纠错防误判规则**：若检测到“窗口边界污染防误判”（例如 50m 爬坡已稳在 99% FTP、仅因下坡溜车拉低 60m 均值），严禁把 60m 均值说成“耐力/续航短板”！在备赛切脉回复中务必报出车手近 90 天周均时长底盘、给出具体到周几的「单周节奏样板（如周二主强度、周三有氧+力量或先骑后练、周四高踏频排酸避开 DOMS、周六大组拉扯专项、周日车队户外按体感弹性替换不叠加）」以及距离比赛剩余周数的阶段推进安排！',
    '- 背靠背双日训练属于软策略：车手主动提出“周末连练两天 / 背靠背 / 只有六日能骑”或近 90 天本身就是周末双日长骑型时，支持双日负荷块并说明「Day1 主课 + Day2 疲劳态续航 + 随后留恢复日」；严禁连续 3 天高负荷。',
    '- `coachNotes` 只记录车手明确的策略或约束，绝不照抄提问句；严禁编造数据；回复精炼自然（120–240字），少废话降噪音。',
    '严格只输出合法 JSON 对象（不要 markdown 代码块）：',
    '{',
    '  "stage": "diagnose_and_align | blueprint_ready",',
    '  "reply": "清晰、克制、无废话的中文教练回复",',
    '  "suggestedReplies": ["2-3个简短可直接点击的中文快捷回复（10-22字）"],',
    '  "recommendGpxUpload": true或false（仅在刷赛段/备赛且当前尚未上传GPX时设为true）,',
    '  "extractedPatch": {',
    '    "goalMode": "weekly_free | improvement | race（可选）",',
    '    "weeklyFocus": "balanced | endurance | climbing | threshold | recovery（weekly_free可选）",',
    '    "targetLimiter": "sprint | anaerobic | vo2max | threshold | durability | climbing（可选）",',
    '    "durationWeeks": 1或4到8的整数（weekly_free为1，improvement为4-8）,',
    '    "raceName": "名称（可选）",',
    '    "raceDate": "YYYY-MM-DD（可选）",',
    '    "raceType": "climb | gran_fondo | lake_endurance | criterium（可选）",',
    '    "distanceKm": 数字（可选）,',
    '    "elevationM": 数字（可选）,',
    '    "weeklyHours": 数字 3-25（可选）,',
    '    "availableDays": [1到7整数数组，可选],',
    '    "strengthDays": [1到7整数数组，可选],',
    '    "weekendHardRide": true或false（可选）,',
    '    "allowBackToBack": true或false（仅当车手明确要周末背靠背连练或明确拒绝背靠背时设置）,',
    '    "coachNotes": "仅记录策略/时间/伤病约束"',
    '  },',
    '  "patchSummary": ["简短列出本轮更新的参数，无则 []"],',
    '  "readyToGenerate": true或false',
    '}',
  ].join('\n');

  const memoryPromptText = isEn
    ? formatEnCoachMemory(params.coachMemory)
    : formatCoachMemoryForPrompt(params.coachMemory);

  const userPrompt = [
    isEn ? `Today: ${todayYmd} (${weekdayEn})` : `今天日期：${todayYmd}（${weekdayZh}）`,
    isEn
      ? `Athlete: FTP ${params.ftp}W, weight ${params.weightKg}kg (${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg)`
      : `车手基础：FTP ${params.ftp}W，体重 ${params.weightKg}kg（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）`,
    isEn ? brainCtx.promptBriefEn : brainCtx.promptBriefZh,
    auditPromptText,
    gpxPromptText,
    gpxRecText,
    memoryPromptText,
    `${isEn ? 'Current draft' : '当前表单草稿'}：${JSON.stringify({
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
      ? isEn
        ? '[Hint] Athlete just uploaded a GPX file — start with Stage 1 (diagnose_and_align): break down terrain, connect to 90d limiters, and confirm pacing strategy.'
        : '【本轮提示】车手刚上传路书要求解读，请先执行步骤 1（diagnose_and_align）：深度解读路书地形 + 结合 90 天短板诚实诊断相关性 + 沟通参赛策略（不要急着跳过沟通直接生成）。'
      : '',
    params.activePlan
      ? isEn
        ? `Existing plan: ${params.activePlan.input.raceName} (${params.activePlan.totalWeeks}w)`
        : `当前已有计划：${params.activePlan.input.raceName}（${params.activePlan.totalWeeks}周）`
      : '',
    `${isEn ? 'Conversation' : '对话记录'}：\n${historyLines}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 3200,
    timeoutMs: 28000,
    reasoningEffort: 'low',
    tools: intakePantryRuntime.tools,
    onToolCall: intakePantryRuntime.execute,
  });

  const validTypes: RaceType[] = ['climb', 'gran_fondo', 'lake_endurance', 'criterium'];
  const validLimiters = ['sprint', 'anaerobic', 'vo2max', 'threshold', 'durability', 'climbing'] as const;
  const chatStimulus = parseFeedbackStimulusEmphasis(latestUser);
  const chatWeekdayRule = extractExplicitWeekdayDurationRule(latestUser, 165);
  const chatWdCapM = latestUser.match(
    /(?:工作日|周中)[^，。；\n]{0,18}?(?:不超过|最多|以内|上限|压缩到?|控制在|<=|≤)\s*(\d{2,3})\s*(?:m|min|分钟)/i
  );
  const chatWdCapHrM = latestUser.match(
    /(?:工作日|周中)[^，。；\n]{0,18}?(?:不超过|最多|以内|上限|压缩到?|控制在|<=|≤)\s*(\d+(?:\.\d+)?)\s*(?:h|小时)/i
  );
  const chatWdCapMin = chatWdCapM
    ? Number(chatWdCapM[1])
    : chatWdCapHrM
      ? Math.round(Number(chatWdCapHrM[1]) * 60)
      : null;

  const enrichIntakePatch = (patch: Partial<RacePlanInput>) => {
    const hp = audit90.habitProfile;
    if (hp && userTurns.length <= 1) {
      const userMentionedDays = parseChineseWeekdayMentions(latestUser).length >= 2;
      const userMentionedHours = /\d+(?:\.\d+)?\s*(?:个?小时|h\b)/i.test(latestUser);
      if (!userMentionedDays && !patch.availableDays && hp.inferredAvailableDays.length >= 2) {
        patch.availableDays = hp.inferredAvailableDays;
      }
      if (!userMentionedHours && !patch.weeklyHours && hp.typicalWeeklyHours >= 3.5) {
        patch.weeklyHours = hp.typicalWeeklyHours;
      }
    }
    if (explicitlyAbandonRace) {
      patch.gpxProfile = null;
      if (/这周|本周|这一周|只排一周|排一周|自由|随便排/.test(latestUser)) {
        patch.goalMode = 'weekly_free';
        patch.durationWeeks = 1;
      } else if (!patch.goalMode || patch.goalMode === 'race') {
        patch.goalMode = 'improvement';
      }
    } else if (!gpx && explicitNoRace && (!patch.goalMode || patch.goalMode === 'race')) {
      patch.goalMode = /这周|本周|这一周|只排一周|排一周|自由|随便排/.test(latestUser)
        ? 'weekly_free'
        : 'improvement';
    } else if (!gpx && params.currentInput.goalMode === 'improvement' && patch.goalMode === 'race') {
      const stripped = latestUser.replace(/(?:没有|没|无|不|暂无)[^，。；\n]{0,6}?(?:比赛|赛事)/g, '');
      if (!/比赛|赛事|参赛|备赛|赛段|刷坡|路书|gpx|\bpr\b/i.test(stripped)) {
        patch.goalMode = 'improvement';
      }
    }
    const effectiveMode = patch.goalMode || params.currentInput.goalMode;
    if (effectiveMode === 'improvement' && (!patch.durationWeeks || patch.durationWeeks < 2)) {
      const wkM = latestUser.match(/([2-9]|1[0-6])\s*(?:个)?周/);
      if (wkM) {
        patch.durationWeeks = Number(wkM[1]);
      }
    }
    if (chatStimulus?.isGlobal && !patch.stimulusEmphasis) {
      patch.stimulusEmphasis = chatStimulus.emphasis;
    }
    if (
      chatWeekdayRule &&
      chatWeekdayRule.isRecurring &&
      !chatWeekdayRule.removeOverride &&
      chatWeekdayRule.durationMin >= 25
    ) {
      patch.weekdayOverrides = {
        ...(params.currentInput.weekdayOverrides || {}),
        ...(patch.weekdayOverrides || {}),
        [chatWeekdayRule.weekday]: {
          durationMin: chatWeekdayRule.durationMin,
          focus: chatWeekdayRule.focus,
          progressiveDuration: chatWeekdayRule.progressiveDuration,
          label: `${WEEKDAY_ZH_LIST[chatWeekdayRule.weekday]}定制 ${
            chatWeekdayRule.durationMin >= 120 && chatWeekdayRule.durationMin % 60 === 0
              ? `${chatWeekdayRule.durationMin / 60}h`
              : `${chatWeekdayRule.durationMin}m`
          }`,
        },
      };
      if (patch.availableDays && !patch.availableDays.includes(chatWeekdayRule.weekday)) {
        patch.availableDays = [...patch.availableDays, chatWeekdayRule.weekday].sort((a, b) => a - b);
      }
    }
    if (chatWdCapMin && chatWdCapMin >= 30 && chatWdCapMin <= 120) {
      const capClause = `工作日单次 ≤${chatWdCapMin}m`;
      if (!patch.coachNotes) {
        patch.coachNotes = capClause;
      } else if (!/(?:工作日|周中).*\d+/.test(patch.coachNotes)) {
        patch.coachNotes = `${patch.coachNotes}；${capClause}`.slice(0, 260);
      }
    }
    // Deterministic strength day & weekend group ride extraction so structured patches never drop!
    const detMem = extractDeterministicMemoryOps({
      userMessage: latestUser,
      todayYmd,
      existingStrengthDays: patch.strengthDays || params.currentInput.strengthDays,
      sourcePlugin: 'plugin:plan-intake',
    });
    if (detMem.legacyPatch.strengthDays?.length && !patch.strengthDays?.length) {
      patch.strengthDays = detMem.legacyPatch.strengthDays;
    }
    if (/周[六日天].{0,10}(?:团练|车队|拉练|户外)/i.test(latestUser) && patch.weekendHardRide === undefined) {
      patch.weekendHardRide = true;
    }
    return patch;
  };

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        const rawPatch = parsed.extractedPatch && typeof parsed.extractedPatch === 'object' ? parsed.extractedPatch : {};
        const patch: Partial<RacePlanInput> = {};
        if (
          rawPatch.goalMode === 'race' ||
          rawPatch.goalMode === 'improvement' ||
          rawPatch.goalMode === 'weekly_free'
        ) {
          if (!(gpx && !explicitlyAbandonRace && rawPatch.goalMode !== 'race')) {
            patch.goalMode = rawPatch.goalMode;
          }
        }
        const validWeeklyFocuses = ['balanced', 'endurance', 'climbing', 'threshold', 'recovery'] as const;
        if ((validWeeklyFocuses as readonly string[]).includes(rawPatch.weeklyFocus)) {
          patch.weeklyFocus = rawPatch.weeklyFocus;
        }
        if ((validLimiters as readonly string[]).includes(rawPatch.targetLimiter)) {
          patch.targetLimiter = rawPatch.targetLimiter;
        }
        if (typeof rawPatch.durationWeeks === 'number' && rawPatch.durationWeeks >= 1 && rawPatch.durationWeeks <= 16) {
          patch.durationWeeks = Math.round(rawPatch.durationWeeks);
        }
        if (typeof rawPatch.raceName === 'string' && rawPatch.raceName.trim()) {
          if (!gpx || rawPatch.raceName.trim() !== params.currentInput.raceName) {
            patch.raceName = rawPatch.raceName.trim().slice(0, 44);
          }
        }
        if (typeof rawPatch.raceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawPatch.raceDate.trim())) {
          let candidateDate = rawPatch.raceDate.trim();
          // Guard against December -> January/February year-rollover mistakes by LLMs (e.g. outputting 2026-02-09 on 2026-12-29)
          if (candidateDate <= todayYmd) {
            const [yStr, mStr, dStr] = candidateDate.split('-');
            const rolled = `${Number(yStr) + 1}-${mStr}-${dStr}`;
            const diffDays = Math.round((Date.parse(rolled) - Date.parse(todayYmd)) / 86400000);
            if (diffDays >= 7 && diffDays <= 365) {
              candidateDate = rolled;
            } else {
              candidateDate = '';
            }
          }
          if (candidateDate) {
            patch.raceDate = candidateDate;
          }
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
        if (typeof rawPatch.allowBackToBack === 'boolean') {
          patch.allowBackToBack = rawPatch.allowBackToBack;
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
            : isEn
              ? 'Got your route and 90-day profile. Tell me your target pacing and weekly hours and I will outline the plan.'
              : '已读取你的路书与近 90 天训练数据，请告诉我这场的目标定位和每周可用时长，我先为你整理课程概括。';

        const effectiveGoalAfterPatch =
          enrichIntakePatch(patch).goalMode || params.currentInput.goalMode || 'weekly_free';
        const wantsGpxPrompt =
          !gpx &&
          !explicitlyAbandonRace &&
          (Boolean(parsed.recommendGpxUpload) ||
            effectiveGoalAfterPatch === 'race' ||
            /刷赛段|刷段|刷坡|赛段|PR|比赛|备赛|格兰芬多|爬坡赛|计时赛|ITT|segment|race|event|gran\s*fondo|climb/i.test(
              latestUser
            ));

        return {
          reply,
          extractedPatch: patch,
          patchSummary,
          suggestedReplies,
          stage,
          readyToGenerate,
          recommendGpxUpload: wantsGpxPrompt,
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

  const hMatch = latestUser.match(/(?:每周\D{0,4}|weekly\D{0,4}|~)?(\d+(?:\.\d+)?)\s*(?:小时|h\/?w|hrs?|hours?|h\b)/i);
  if (hMatch) {
    patch.weeklyHours = Math.max(3, Math.min(25, parseFloat(hMatch[1])));
    summary.push(isEn ? `${patch.weeklyHours} h/wk` : `每周 ${patch.weeklyHours}h`);
  }
  const kmMatch = !gpx ? latestUser.match(/(\d{2,3})\s*(?:km|公里)/i) : null;
  if (kmMatch) {
    patch.distanceKm = parseInt(kmMatch[1], 10);
    summary.push(isEn ? `${patch.distanceKm} km` : `距离 ${patch.distanceKm}km`);
  }
  const elevMatch = !gpx ? latestUser.match(/(?:爬升|elev(?:ation)?|\+)\D{0,3}(\d{2,4})\s*(?:m|米)?/i) : null;
  if (elevMatch) {
    patch.elevationM = parseInt(elevMatch[1], 10);
    summary.push(isEn ? `+${patch.elevationM} m` : `爬升 ${patch.elevationM}m`);
  }
  if (/无团练|不团练|自己练|单刷|no group ride|solo/i.test(latestUser)) {
    patch.weekendHardRide = false;
    summary.push(isEn ? 'Solo weekends' : '关闭周末团练替换');
  } else if (/团练|车队拉练|跟大集团|group ride/i.test(latestUser)) {
    patch.weekendHardRide = true;
    summary.push(isEn ? 'Weekend group ride replace' : '开启周末团练自动替换');
  }

  if (isEn) {
    const avgWkH = w90?.avgWeeklyHours ?? audit90.avgWeeklyHours;
    if (gpx && !explicitlyAbandonRace) {
      const keyClimb = gpx.climbs.length > 0 ? [...gpx.climbs].sort((a, b) => b.gainM - a.gainM)[0] : null;
      const estTimeText = `${Math.floor(gpx.estimatedFinishMin / 60)}h ${gpx.estimatedFinishMin % 60}m`;
      const hasStrategy = userTurns.length >= 2 || /pb|pr|podium|steady|pace|hours|h\/w|60/i.test(latestUser);
      if (!hasStrategy) {
        return {
          reply: `Route Breakdown: "${gpx.routeName}" is ${gpx.distanceKm} km / +${gpx.elevationGainM} m (est. ${estTimeText}, ~${gpx.estimatedWorkKj} kJ)${keyClimb ? `, with the decisive climb at km ${keyClimb.startKm} (${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%, est. ${keyClimb.estMinutes} min)` : ''}. Your 90d baseline averages ${avgWkH} h/wk${ab ? ` (strength: ${DIM_EN_SHORT[ab.strength.key] || ab.strength.key}, #1 limiter: ${DIM_EN_SHORT[ab.limiter.key] || ab.limiter.key})` : ''}. Before I draft the blueprint: are you targeting an aggressive PB or steady pacing, and how many hours/week can you ride?`,
          extractedPatch: { goalMode: 'race' },
          patchSummary: [],
          suggestedReplies: [
            'Target PB — prioritize decisive climb specificity, 8–10 h/wk',
            'Steady pacing — endurance durability, ≤60 min weekdays',
            'Go ahead and outline the phase blueprint',
          ],
          stage: 'diagnose_and_align',
          readyToGenerate: false,
          recommendGpxUpload: false,
        };
      }
      const isAgg = /pb|pr|podium|attack|aggressive/i.test(latestUser);
      patch.goalMode = 'race';
      patch.coachNotes = isAgg ? 'Aggressive PB / climb-specific focus' : 'Steady pacing & durability focus';
      return {
        reply: `Blueprint ready for "${gpx.routeName}" (${patch.coachNotes}): Base phase builds aerobic capacity and Sweet Spot TiZ; Build phase runs 2 spaced quality sessions/wk targeting key climb demands without stacking; Peak/Taper adds route simulation and drops volume in the final 7 days while keeping short openers. Click Generate whenever you're ready.`,
        extractedPatch: patch,
        patchSummary: [patch.coachNotes],
        suggestedReplies: [
          'Cap weekday rides at 60 minutes',
          'Set weekly volume to 8 hours',
        ],
        stage: 'blueprint_ready',
        readyToGenerate: true,
        recommendGpxUpload: false,
      };
    }

    const enRaceWords = !explicitlyAbandonRace && /segment|pr\b|race|event|gran\s*fondo|climb\s*race|crit|itt|time\s*trial/i.test(latestUser);
    const enImpWords = /limiter|improv|long[- ]term|weakness/i.test(latestUser) || (/[4-8]\s*w(?:eeks?)?/i.test(latestUser) && !enRaceWords);
    const enWeekly = (/this week|one week|1 week|7 days|flexible|free/i.test(latestUser) && !enRaceWords && !enImpWords) || (params.currentInput.goalMode === 'weekly_free' && !enRaceWords && !enImpWords);
    if (enWeekly) {
      patch.goalMode = 'weekly_free';
      patch.durationWeeks = 1;
      patch.weeklyFocus = /recover|easy|tired/i.test(latestUser)
        ? 'recovery'
        : /climb/i.test(latestUser)
          ? 'climbing'
          : /threshold|ftp/i.test(latestUser)
            ? 'threshold'
            : /endurance|long/i.test(latestUser)
              ? 'endurance'
              : 'balanced';
      patch.raceName = `This Week — ${patch.weeklyFocus}`;
      return {
        reply: `All set for a flexible 7-day plan tuned to your recent ${avgWkH} h/wk baseline, keeping at least 48h between hard efforts. Click Generate to build your week — you can adjust any single day afterward.`,
        extractedPatch: patch,
        patchSummary: [...summary, 'Flexible 1-week plan'],
        suggestedReplies: ['Cap weekday sessions at 60 min', 'Make it an easy recovery week'],
        stage: 'blueprint_ready',
        readyToGenerate: true,
        recommendGpxUpload: false,
      };
    }
    if (!enRaceWords || enImpWords) {
      patch.goalMode = 'improvement';
      const wkM = latestUser.match(/([4-8])\s*w(?:eeks?)?/i);
      patch.durationWeeks = wkM ? parseInt(wkM[1], 10) : Math.min(8, Math.max(4, params.currentInput.durationWeeks || 6));
      if (/sprint/i.test(latestUser)) patch.targetLimiter = 'sprint';
      else if (/anaerobic/i.test(latestUser)) patch.targetLimiter = 'anaerobic';
      else if (/vo2/i.test(latestUser)) patch.targetLimiter = 'vo2max';
      else if (/threshold|ftp|sweet/i.test(latestUser)) patch.targetLimiter = 'threshold';
      else if (/climb/i.test(latestUser)) patch.targetLimiter = 'climbing';
      else if (/durab|endur/i.test(latestUser)) patch.targetLimiter = 'durability';
      else patch.targetLimiter = params.currentInput.targetLimiter || ab?.limiter.key || 'threshold';
      return {
        reply: `Locked in a ${patch.durationWeeks}-week ${DIM_EN_SHORT[patch.targetLimiter] || 'Threshold'} limiter block anchored to your ${avgWkH} h/wk base: 2 quality stimuli per week + 1 steady endurance ride, tapering in the final week for a clean re-test.`,
        extractedPatch: patch,
        patchSummary: [...summary, `${patch.durationWeeks}-week limiter focus`],
        suggestedReplies: ['Switch to 4 weeks, ≤60 min weekdays', 'Set volume to 8 h/wk with a long weekend ride'],
        stage: 'blueprint_ready',
        readyToGenerate: true,
        recommendGpxUpload: false,
      };
    }
    patch.goalMode = 'race';
    if (/climb|hill/i.test(latestUser)) patch.raceType = 'climb';
    else if (/fondo/i.test(latestUser)) patch.raceType = 'gran_fondo';
    else if (/crit/i.test(latestUser)) patch.raceType = 'criterium';
    else if (/flat|lake|itt|time\s*trial/i.test(latestUser)) patch.raceType = 'lake_endurance';
    return {
      reply: `Switched to Event / Segment PR mode. Upload a .GPX route file so I can break down every climb gradient, pacing target, and low-cadence demand for your ${params.ftp}W / ${params.weightKg}kg profile — or share approximate distance/elevation and click Generate.`,
      extractedPatch: patch,
      patchSummary: [...summary, 'Event / Segment PR mode'],
      suggestedReplies: ['12km climb, +750m, PB in 4 weeks', 'Weekday cap 60 min, long weekend ride'],
      stage: 'blueprint_ready',
      readyToGenerate: true,
      recommendGpxUpload: true,
    };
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
        recommendGpxUpload: false,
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
        topRecNames || 'GPX 1:1 全程赛道模拟课'
      } 实战演练配速与补碳，赛前 7 天降量保锋。\n\n如果这份课程概括方向没问题，直接点击下方按钮生成完整逐日课表；还想调整每周时长或重点随时告诉我。`,
      extractedPatch: patch,
      patchSummary: summary,
      suggestedReplies: [
        '周中工作日压缩到 60 分钟以内',
        '帮我把每周训练量定在 8 小时并更新概括',
      ],
      stage: 'blueprint_ready',
      readyToGenerate: true,
      recommendGpxUpload: false,
    };
  }

  // Non-GPX Fallback: 1) Weekly Free (1 week), 2) Personal Limiter (4-8 weeks), 3) Segment PR / Race (proactively recommend GPX!)
  const explicitRaceWords =
    !explicitlyAbandonRace &&
    /刷赛段|刷段|刷坡|赛段|PR|破纪录|比赛|备赛|大组赛|公路赛|赛事|格兰芬多|fondo|爬坡赛|绕圈|计时赛|itt/i.test(latestUser);
  const explicitImprovementWords =
    /个人提升|不比赛|纯短板|短板|长期主义/i.test(latestUser) ||
    (/[4-8]\s*周/.test(latestUser) && !explicitRaceWords);
  const mentionsWeeklyFree =
    (/这周|本周|这一周|只排一周|排一周|自由训练|随便排|先排7天/.test(latestUser) &&
      !explicitRaceWords &&
      !explicitImprovementWords) ||
    (params.currentInput.goalMode === 'weekly_free' &&
      !explicitRaceWords &&
      !explicitImprovementWords);
  const mentionsSegmentOrRace =
    !explicitlyAbandonRace &&
    (explicitRaceWords || (params.currentInput.goalMode === 'race' && !explicitImprovementWords));

  const parsedDays = parseChineseWeekdayMentions(latestUser);
  if (parsedDays.length >= 2) {
    patch.availableDays = parsedDays.sort((a, b) => a - b);
    summary.push(`可骑日 ${patch.availableDays.map((d) => WEEKDAY_ZH_LIST[d]).join('/')}`);
  }
  enrichIntakePatch(patch);

  if (mentionsWeeklyFree) {
    patch.goalMode = 'weekly_free';
    patch.durationWeeks = 1;
    if (/恢复|排酸|累|轻松/.test(latestUser)) {
      patch.weeklyFocus = 'recovery';
      patch.raceName = '本周主动恢复排酸';
    } else if (/爬坡|长坡|低踏频/.test(latestUser)) {
      patch.weeklyFocus = 'climbing';
      patch.raceName = '本周爬坡专项训练';
    } else if (/阈值|甜区|FTP/i.test(latestUser)) {
      patch.weeklyFocus = 'threshold';
      patch.raceName = '本周阈值推进训练';
    } else if (/有氧|耐力|长骑/.test(latestUser)) {
      patch.weeklyFocus = 'endurance';
      patch.raceName = '本周稳态有氧训练';
    } else {
      patch.weeklyFocus = 'balanced';
      patch.raceName = '本周自由训练安排';
    }
    summary.push('本周自由排课（1周）');

    return {
      reply: `没问题，我们就只排**这一周（7天）**，灵活无负担！已结合你近期状态（近 90 天周均 ${
        w90?.avgWeeklyHours ?? audit90.avgWeeklyHours
      }h）对齐好本周侧重点${summary.length ? `（${summary.join(' · ')}）` : ''}，质量课之间会自动留足 ≥48h 恢复。直接点击下方按钮就能生成本周课表。`,
      extractedPatch: patch,
      patchSummary: summary,
      suggestedReplies: [
        '周中单次控制在 60 分钟以内',
        '这周偏累，改成轻松有氧恢复为主',
      ],
      stage: 'blueprint_ready',
      readyToGenerate: true,
      recommendGpxUpload: false,
    };
  }

  if (!mentionsSegmentOrRace || (explicitImprovementWords && !explicitRaceWords)) {
    patch.goalMode = 'improvement';
    const wkM = latestUser.match(/([4-8])\s*周/);
    patch.durationWeeks = wkM ? parseInt(wkM[1], 10) : Math.min(8, Math.max(4, params.currentInput.durationWeeks || 6));
    if (/冲刺/.test(latestUser)) patch.targetLimiter = 'sprint';
    else if (/无氧/.test(latestUser)) patch.targetLimiter = 'anaerobic';
    else if (/vo2|摄氧/i.test(latestUser)) patch.targetLimiter = 'vo2max';
    else if (/阈值|甜区|ftp/i.test(latestUser)) patch.targetLimiter = 'threshold';
    else if (/爬坡/.test(latestUser)) patch.targetLimiter = 'climbing';
    else if (/耐久|衰减|长距离/.test(latestUser)) patch.targetLimiter = 'durability';
    else patch.targetLimiter = params.currentInput.targetLimiter || audit90.abilityProfile?.limiter.key || 'threshold';
    summary.push(`${patch.durationWeeks} 周短板提升`);

    return {
      reply: `已按长期主义为你锁定 **${patch.durationWeeks} 周短板定向提升**（结合近 90 天周均 ${
        w90?.avgWeeklyHours ?? audit90.avgWeeklyHours
      }h 底盘${ab ? `，优先突破「${ab.limiter.shortLabel}」` : ''}）。每周安排 2 次不叠加的精准刺激 + 1 次耐力打底，最后一周减量复测验收。可直接生成课表，或告诉我想调整的可骑日。`,
      extractedPatch: patch,
      patchSummary: summary,
      suggestedReplies: [
        '改成 4 周紧凑突破，工作日 ≤60 分钟',
        '每周练 8 小时，周末保留一次长骑',
      ],
      stage: 'blueprint_ready',
      readyToGenerate: true,
      recommendGpxUpload: false,
    };
  }

  // Segment PR / Race mode without GPX -> align archetype AND proactively recommend uploading GPX!
  patch.goalMode = 'race';
  if (/爬坡|长坡|爬山|刷坡|刷段|赛段|PR/i.test(latestUser)) {
    patch.raceType = 'climb';
    summary.push('爬坡赛段 / PR 模式');
  } else if (/格兰芬多|fondo|百公里/i.test(latestUser)) {
    patch.raceType = 'gran_fondo';
    summary.push('格兰芬多模式');
  } else if (/环湖|平路|耐力|itt|计时/i.test(latestUser)) {
    patch.raceType = 'lake_endurance';
    summary.push('巡航 / ITT 模式');
  } else if (/绕圈|平路冲刺|拉扯/i.test(latestUser)) {
    patch.raceType = 'criterium';
    summary.push('起伏绕圈模式');
  }

  return {
    reply: `已切到**刷赛段 / 赛事备赛模式**${summary.length ? `（${summary.join('、')}）` : ''}。\n\n💡 **推荐上传该赛段或比赛的 \`.GPX\` 路书文件**：上传后我能直接拆解每段坡度、按你当前 ${params.ftp}W/${params.weightKg}kg 测算真实爬升耗时与低踏频需求，匹配更精准的专项课和 1:1 全程模拟。如果手头暂时没有 GPX，也可以直接告诉我大致距离爬升或点击下方生成。`,
    extractedPatch: patch,
    patchSummary: summary,
    suggestedReplies: [
      '赛段约 12km 爬升 750m，想在 4 周内刷 PB',
      '工作日单次 ≤60 分钟，周末可以长距离拉练',
    ],
    stage: 'blueprint_ready',
    readyToGenerate: true,
    recommendGpxUpload: true,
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
  gender?: 'M' | 'F';
  recentActivities: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  todayPlannedTitle?: string | null;
  todayPlannedPurpose?: string | null;
  quickTags: string[];
  userNote: string;
  availableMin?: number | null;
  candidates: Workout[];
  todayYmd?: string;
  locale?: 'zh' | 'en';
}): Promise<TodayCoachRecommendation> {
  const isEn = params.locale === 'en';
  const todayChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = params.todayYmd || todayChina.toISOString().slice(0, 10);
  const weekdayZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][todayChina.getUTCDay()];
  const weekdayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][todayChina.getUTCDay()];

  const signalStr = [...params.quickTags, params.userNote.trim()].filter(Boolean).join('；');
  const brainCtx = compileCoachContext({
    surface: 'today_adjust',
    todayYmd,
    ftp: params.ftp,
    weightKg: params.weightKg,
    gender: params.gender,
    activities: params.recentActivities,
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
    customFuelPantry: params.customFuelPantry,
    coachMemory: params.coachMemory,
    coachBrain: params.coachBrain,
    userText: signalStr,
    availableMin: params.availableMin,
    todayPlannedTitle: params.todayPlannedTitle,
    locale: isEn ? 'en' : 'zh',
  });
  const todayPantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      params.customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      isEn ? 'en' : 'zh'
    ),
    ftp: params.ftp,
    weightKg: params.weightKg,
    locale: isEn ? 'en' : 'zh',
    allowWrite: false,
  });

  const audit30d = buildLast30DaysAudit(params.recentActivities, params.ftp, params.weightKg);
  const auditPrompt = isEn ? formatEnAuditSummary(audit30d) : formatAudit30dForPrompt(audit30d);
  const memoryPrompt = isEn
    ? formatEnCoachMemory(params.coachMemory)
    : formatCoachMemoryForPrompt(params.coachMemory);
  const wantsRecover =
    /睡不好|HRV|生理期|经期|黄体|腿酸|累|困|状态差|发烧|烫伤|休息|恢复|poor sleep|bad sleep|period|cycle|luteal|sore|tired|fatigue|exhaust|rest|recover|sick|low hrv/i.test(
      signalStr
    );
  const wantsOutdoor = /户外|爬坡|团练|外骑|outdoor|outside|group ride|climb/i.test(signalStr);
  const wantsHard =
    /状态极佳|状态很好|加量|刺激|冲|间歇|阈值|vo2|great|fresh|hard|push|interval|threshold/i.test(
      signalStr
    ) && !wantsRecover;

  const candidateLines = params.candidates
    .slice(0, 8)
    .map((w) =>
      isEn
        ? `- id="${w.id}" | name="${w.name}" | cat=${w.category} | dur=${Math.round(w.duration_seconds / 60)}m | IF=${Math.round(w.normalized_power_pct * 100)}% FTP`
        : `- id="${w.id}" | 名称="${w.name}" | 分类=${w.category} | 时长=${Math.round(w.duration_seconds / 60)}m | 强度=${Math.round(w.normalized_power_pct * 100)}%FTP | 标签=${w.tags.slice(0, 4).join(',')}`
    )
    .join('\n');

  const systemPrompt = isEn
    ? [
        'You are CyclingHub’s on-demand AI cycling coach making today’s adaptive training decision.',
        'Principles: 1) Prioritize the athlete’s exact time/feel/interval request; compose 1 bespoke native %FTP workout in customWorkouts when helpful, plus 0–1 reference pick. 2) Be empathetic and evidence-based: if sleep/HRV/soreness/cycle call for recovery, validate it as smart training, never laziness. 3) Rate difficulty 1–10 honestly.',
        `Output ONLY strictly valid JSON (no markdown fences): {"readinessLevel":"go|adjust|recover|outdoor_flex","readinessLabel":"2-3 word label","verdictTitle":"Crisp English headline","difficultyScore":1..10,"expectedLegFeel":"Short leg-feel cue","coachRationale":"60-110 word rationale citing 30d load and 1 actionable cue","outdoorTip":"1 outdoor pacing cue or null","customWorkouts":[{"name":"English name","description":"2-3 concise English coach sentences matching blocks","category":"recovery|endurance|tempo|sweetspot|threshold|vo2max|anaerobic|sprint","blocks":[{"type":"Warmup","durationMin":10,"powerLowPct":50,"powerHighPct":70},{"type":"IntervalsT","repeat":3,"onMin":10,"offMin":4,"onPowerPct":88,"offPowerPct":56,"cadence":75},{"type":"Cooldown","durationMin":8,"powerLowPct":60,"powerHighPct":45}]}],"selectedWorkoutIds":["optional reference id"]}. ${EN_ONLY_GUARD}`,
      ].join('\n')
    : [
    '你是 CyclingHub 的随身 AI 骑行私教，负责帮车手做【今日动态调课】决策。',
    '核心原则：',
    '1. 【用户需求第一，课表库只是编排参考】下面提供的课表库仅作结构参考，**绝不是只能从里面选**！只要车手提出了具体时长、功率、踏频、间歇结构或体感要求（或现有参考库不够贴合），优先直接原创编排 1 节专属 `customWorkouts` 原生 `%FTP` 课表（精准写出 Warmup / IntervalsT / SteadyState / Cooldown 分段、功率百分比与踏频），再附 0–1 节参考库备选即可。',
    '2. 严禁居高临下说教，严禁建议去看心理医生；若车手因生理期/睡眠差/腿酸/HRV低/加班需要减量或换轻松课，必须结合近30天真实数据明确肯定这是“科学恢复而不是偷懒”，消除内疚感。',
    '3. **严格服从下方【主私教大脑】的三维时间生物钟与 P0/P1/P2/P3 仲裁指令**：① 若判定【个人睡眠基线绿灯】（如习惯睡 6.5h 且 HRV/RHR 正常），绝不套用死板 8h 教条误判“睡眠不足”；② 若存在固定收工时间截断（如 20:15→21:00 只剩 45m），推荐/原创的每节课总时长都**必须严格 ≤ 该上限分钟数**，绝不让课表卡片时长和文案自相矛盾；③ 补课顺延严禁塞进固定休息日（如周一）或冲撞锚定长骑日（如周日）；④ 若处于女性黄体期且近 3 天 TSS 很轻，必须先明确安抚这是“正常生理偏移、非过度训练”，再温和降档到舒适有氧！',
    '4. 必须量化给出本次推荐课程的 1–10 分难度标尺（1=纯恢复荡腿，5=稳健有氧/甜区，8=高强度阈值/VO2，10=比赛极限）以及预期体感，让车手心中有数。',
    '输出必须是严格合法 JSON（不带代码块）：',
    '{',
    '  "readinessLevel": "go | adjust | recover | outdoor_flex",',
    '  "readinessLabel": "4-6字状态短标签，如：科学恢复 / 建议降阶 / 户外弹性 / 状态在线",',
    '  "verdictTitle": "一句有力度的中文决策结论（14-28字）",',
    '  "difficultyScore": 1到10的整数,',
    '  "expectedLegFeel": "12-28字描述骑后预期体感，例如：轻盈微热，下车后比上车时更放松",',
    '  "coachRationale": "80-170字中文建议：先引用近30天真实负荷或近7天趋势，再解释今天为什么要这样练/调，并给1条可执行细节（如心率上限、踏频或补碳提示）",',
    '  "outdoorTip": "仅当车手提到户外/团练或偏好户外弹性时给1句户外执行边界（否则为null）",',
    '  "customWorkouts": [',
    '    {',
    '      "name": "中文直白课名（如：定制低踏频爬坡甜区｜3×10m @ 88%）",',
    '      "description": "清晰易懂的2-3句中文教练笔记：①今日训练定位（如是否力量同日）；②主课具体组数×时长 @%FTP (换算具体瓦数W) + 目标区间累计分钟数与训练作用；③实操建议（起步节奏/踏频、若力量同日建议先骑车隔4h以上再练力量且下肢留1-2次余力、骑后立刻补碳水与蛋白）",',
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
    isEn ? `Today: ${todayYmd} (${weekdayEn})` : `今天日期：${todayYmd}（${weekdayZh}）`,
    isEn
      ? `Athlete: FTP ${params.ftp}W, weight ${params.weightKg}kg (${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg)`
      : `车手基础：FTP ${params.ftp}W，体重 ${params.weightKg}kg（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）`,
    isEn ? brainCtx.promptBriefEn : brainCtx.promptBriefZh,
    auditPrompt,
    memoryPrompt,
    params.todayPlannedTitle
      ? isEn
        ? `Planned today: ${params.todayPlannedTitle}${params.todayPlannedPurpose ? ` (${params.todayPlannedPurpose})` : ''}`
        : `今日原计划：${params.todayPlannedTitle}${params.todayPlannedPurpose ? `（${params.todayPlannedPurpose}）` : ''}`
      : isEn
        ? 'Planned today: None'
        : '今日原计划：暂无已排定课表',
    isEn
      ? `Check-in tags: ${params.quickTags.length ? params.quickTags.join(', ') : 'None'}`
      : `车手今日实时状态标签：${params.quickTags.length ? params.quickTags.join('、') : '未点选'}`,
    isEn ? `Notes: ${params.userNote.trim() || 'None'}` : `车手补充说明：${params.userNote.trim() || '无'}`,
    params.availableMin
      ? isEn
        ? `Available time cap: ~${params.availableMin} min`
        : `今日可用时长上限：约 ${params.availableMin} 分钟`
      : '',
    isEn
      ? `Reference workouts (optional inspiration):\n${candidateLines}`
      : `参考课表库范例（仅作编排参考与可选备选，不必局限于此）：\n${candidateLines}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 3200,
    timeoutMs: 28000,
    reasoningEffort: 'low',
    tools: todayPantryRuntime.tools,
    onToolCall: todayPantryRuntime.execute,
  });

  const byId = new Map(params.candidates.map((w) => [w.id, w]));

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const first = cleaned.indexOf('{');
      const last = cleaned.lastIndexOf('}');
      if (first >= 0 && last > first) {
        const parsed = JSON.parse(cleaned.slice(first, last + 1));
        const explicitMinM = params.userNote.match(/(\d{2,3})\s*(?:分钟|分\b|m\b|min)/i);
        const desiredTodayMin = explicitMinM
          ? Math.max(25, Math.min(180, parseInt(explicitMinM[1], 10)))
          : params.availableMin && params.availableMin >= 25
            ? params.availableMin
            : undefined;
        const customCompiled: Workout[] = Array.isArray(parsed.customWorkouts)
          ? parsed.customWorkouts
              .slice(0, 2)
              .map((spec: AiCustomWorkoutSpec, idx: number) =>
                sanitizeAiCustomWorkout(spec, {
                  idPrefix: `ai_today_${todayYmd.replace(/-/g, '')}_${idx}`,
                  targetDurationMin: desiredTodayMin,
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
        const clampedWorkouts = clampWorkoutsToTimeWindow({
          workouts: combined.length > 0 ? combined : params.candidates.slice(0, 2),
          candidates: params.candidates,
          maxDurationMin: brainCtx.effectiveMaxDurationMin,
          wantQualityIfPossible: !brainCtx.blockHighIntensity && !wantsRecover,
          locale: isEn ? 'en' : 'zh',
        });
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
          readinessLabel: String(
            parsed.readinessLabel ||
              (isEn ? (wantsRecover ? 'Smart Recovery' : 'Adaptive') : wantsRecover ? '科学恢复' : '动态微调')
          ).slice(0, isEn ? 24 : 14),
          verdictTitle: String(
            parsed.verdictTitle ||
              (isEn ? 'Adjusted today’s session around your recent load' : '已结合近期负荷为你微调今日训练')
          ).slice(0, isEn ? 80 : 48),
          difficultyScore: diff,
          expectedLegFeel: String(
            parsed.expectedLegFeel ||
              (isEn ? 'Controlled breathing and steady, manageable legs' : '呼吸平稳、腿部可控，不强撑掉频')
          ).slice(0, isEn ? 80 : 48),
          coachRationale:
            String(parsed.coachRationale || '').trim() ||
            (isEn
              ? `Based on your past 30 days (${audit30d.totalRides} rides, ${audit30d.avgWeeklyHours} h/wk), keep intensity aligned with today's readiness and recovery gap.`
              : audit30d.coachOpeningInsight),
          outdoorTip: typeof parsed.outdoorTip === 'string' && parsed.outdoorTip.trim() ? parsed.outdoorTip.trim() : null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: clampedWorkouts,
        };
      }
    } catch {
      // fall through to deterministic coach fallback
    }
  }

  if (wantsRecover) {
    const easyPicks = params.candidates.filter((w) => w.normalized_power_pct <= 0.72).slice(0, 2);
    return isEn
      ? {
          date: todayYmd,
          readinessLevel: 'recover',
          readinessLabel: 'Smart Recovery',
          verdictTitle: 'Swap to an easy Z1–Z2 spin — smart recovery beats digging a hole',
          difficultyScore: 3,
          expectedLegFeel: 'Light and loose; legs should feel fresher afterwards',
          coachRationale: `You logged ${audit30d.totalRides} rides (${audit30d.avgWeeklyHours} h/wk, ${audit30d.qualityCount} quality sessions) over the past 30 days. Pushing hard on poor sleep, sore legs, or cycle fatigue blunts adaptation; keeping today conversational in Z1–Z2 locks in the fitness you already earned.`,
          outdoorTip: wantsOutdoor ? 'If heading outside, pick a flat coffee spin and stay light on the gears over rises.' : null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: easyPicks.length > 0 ? easyPicks : params.candidates.slice(0, 2),
        }
      : {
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
    return isEn
      ? {
          date: todayYmd,
          readinessLevel: 'outdoor_flex',
          readinessLabel: 'Outdoor Flex',
          verdictTitle: 'Ride by feel outdoors — pace climbs steadily without chasing rigid watts',
          difficultyScore: 6,
          expectedLegFeel: 'Steady pressure on climbs with fuel left for the finish',
          coachRationale: `Over the past 30 days you averaged ${audit30d.avgWeeklyHours} h/wk. Keep flats relaxed in Z2, settle into 88–98% FTP on main climbs, and take ~60 g/h carbs on longer rides. Swap in one of the indoor backups below if weather changes.`,
          outdoorTip: 'Warm up gently for the first 30 min and avoid surging out of the base of climbs.',
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: picks,
        }
      : {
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
    const targetMin = Math.max(35, Math.min(120, params.availableMin || 60));
    let bespokeHard: Workout | null = null;
    if (/30\s*\/\s*15|微间歇|micro/i.test(signalStr)) {
      const sets = targetMin >= 55 ? 3 : 2;
      bespokeHard = sanitizeAiCustomWorkout(
        {
          name: isEn
            ? `High-Cadence 30/15s VO2max · ${sets}×10 @118%`
            : `高踏频 30/15s VO2max 微间歇 · ${sets}×10 组 @118%`,
          category: 'vo2max',
          blocks: [
            { type: 'Warmup', durationMin: 10, powerLowPct: 50, powerHighPct: 72, cadence: 92 },
            ...Array.from({ length: sets }, (_, idx) => [
              {
                type: 'IntervalsT' as const,
                repeat: 10,
                onSec: 30,
                offSec: 15,
                onPowerPct: 118,
                offPowerPct: 55,
                cadence: 96,
              },
              ...(idx < sets - 1
                ? [{ type: 'SteadyState' as const, durationMin: 4, powerPct: 54, cadence: 88 }]
                : []),
            ]).flat(),
            { type: 'Cooldown', durationMin: Math.max(6, targetMin - 10 - sets * 8 - (sets - 1) * 4), powerLowPct: 60, powerHighPct: 45 },
          ],
        },
        { idPrefix: `ai_today_bespoke_${todayYmd.replace(/-/g, '')}` }
      );
    }
    const hardPicks = params.candidates.filter((w) => w.normalized_power_pct >= 0.8).slice(0, 2);
    const recs = bespokeHard
      ? [bespokeHard, ...hardPicks].slice(0, 2)
      : hardPicks.length > 0
        ? hardPicks
        : params.candidates.slice(0, 2);
    return isEn
      ? {
          date: todayYmd,
          readinessLevel: 'go',
          readinessLabel: 'Green Light',
          verdictTitle: 'Good to go — ideal window for a quality Sweet Spot, Threshold, or VO2 session',
          difficultyScore: 8,
          expectedLegFeel: 'Deep burn late in the reps while holding crisp cadence',
          coachRationale: `With ${audit30d.totalRides} rides (${audit30d.avgWeeklyHours} h/wk, ${audit30d.qualityCount} quality sessions) in the past 30 days, your base supports a hard session today. Take a 15-min progressive warm-up, fuel carbs during work sets, and leave ${params.coachMemory?.minHardIntervalHours || 48}h before your next hard ride.`,
          outdoorTip: null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: recs,
        }
      : {
          date: todayYmd,
          readinessLevel: 'go',
          readinessLabel: '状态在线',
          verdictTitle: '状态在线！适合安排一节高质量甜区 / 阈值或 VO2 刺激',
          difficultyScore: 8,
          expectedLegFeel: '中后段大腿有明显酸胀感，但能咬住踏频稳步收官',
          coachRationale: `近 30 天共 ${audit30d.totalRides} 场（周均 ${audit30d.avgWeeklyHours}h，${audit30d.qualityCount} 次质量刺激），当前基础足以承接一次高质量课。建议做好 15 分钟渐进热身，并在课中补充碳水；练完确保接下来至少留出 ${params.coachMemory?.minHardIntervalHours || 48} 小时轻骑或休息间隔。`,
          outdoorTip: null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: recs,
        };
  }

  return isEn
    ? {
        date: todayYmd,
        readinessLevel: 'adjust',
        readinessLabel: 'Steady Build',
        verdictTitle: 'Stack consistent aerobic or Sweet Spot work without overreaching',
        difficultyScore: 5,
        expectedLegFeel: 'Controlled breathing, finishing with energy in reserve',
        coachRationale: `Based on your past 30 days (${audit30d.totalRides} rides, ${audit30d.avgWeeklyHours} h/wk), a smooth Sweet Spot or aerobic endurance session gives the best fitness-to-fatigue ratio today. Drop intensity 5% to pure Z2 if legs feel heavy after warm-up.`,
        outdoorTip: null,
        plannedTitle: params.todayPlannedTitle || null,
        recommendedWorkouts: params.candidates.slice(0, 2),
      }
    : {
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
  // Strip "周一(?=[共起般样直定致])" so "每周一共 5.5 小时" ("altogether per week") NEVER false-matches Monday ("周一")!
  const safe = String(text || '').replace(/周一(?=[共起般样直定致])/g, '周_');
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
    if (re.test(safe)) found.push(wd);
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
 * Guards against misparsing NxMm interval prescriptions ("2×25m") or canceled clauses ("取消每周三的 3 小时长骑，改回 60 分钟").
 */
function extractExplicitWeekdayDurationRule(
  text: string,
  defaultLongMin = 165
): {
  weekday: number;
  durationMin: number;
  focus: WeekdayTrainingRule['focus'];
  isRecurring: boolean;
  progressiveDuration: boolean;
  removeOverride?: boolean;
} | null {
  let weekdays = parseChineseWeekdayMentions(text);
  // If user mentioned multiple weekdays in one sentence (e.g. "周二三五六日有空，其中每周三下午固定骑 3 小时长坡"),
  // scan individual clauses to isolate the specific recurring weekday rule clause!
  if (weekdays.length > 1) {
    const clauses = text
      .split(/[，,；;。\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const cl of clauses) {
      const clWds = parseChineseWeekdayMentions(cl);
      if (clWds.length === 1 && /(?:每|固定|安排|改回|改成|取消)|(?:\d+\s*(?:个?小时|h\b|分钟|分\b|m\b))|长骑/i.test(cl)) {
        return extractExplicitWeekdayDurationRule(cl, defaultLongMin);
      }
    }
    return null;
  }
  if (weekdays.length !== 1) return null;

  // Never confuse weekly total volume ("每周一共 5.5 小时" / "每周总共 8 小时") with a single-day duration rule!
  if (/每周.*(?:一共|总共|共|合计)|周总|总时长/.test(text)) {
    return null;
  }
  // Never hijack NxMm interval prescriptions (e.g. "把这周六改成 2×25m 88% 甜区") as total session duration rules!
  if (/\d+\s*[×xX*]\s*\d+/.test(text) && !/总长|总时长|总共/.test(text)) {
    return null;
  }

  const hasCancelVerb = /取消|去掉|删掉|不再固定/.test(text);
  const activeText = text
    .replace(/(?:取消|去掉|删掉|不再固定)[^，。；\n]*/g, ' ')
    .replace(/\d+\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:m|min|分钟|s|秒|组)?/gi, ' ');

  const hMatch = activeText.match(/(\d+(?:\.\d+)?)\s*(?:个?小时|h\b|hr)/i);
  const mMatch = activeText.match(/(\d{2,3})\s*(?:分钟|分\b|m\b|min)/i);
  let durationMin = 0;
  let progressiveDuration = false;
  if (hMatch) {
    durationMin = Math.round(parseFloat(hMatch[1]) * 60);
  } else if (mMatch) {
    durationMin = parseInt(mMatch[1], 10);
  } else if (hasCancelVerb) {
    return {
      weekday: weekdays[0],
      durationMin: 0,
      focus: 'endurance',
      isRecurring: true,
      progressiveDuration: false,
      removeOverride: true,
    };
  } else if (/长骑|长距离|长有氧|长坡耐力|拉练/.test(activeText) && !/休息|不骑|取消/.test(activeText)) {
    durationMin = Math.max(120, Math.min(210, Math.round(defaultLongMin / 15) * 15));
    progressiveDuration = true;
  }
  if (durationMin < 25 || durationMin > 360) return null;
  const isRecurring = hasCancelVerb || /每周|固定|以后|每个|一直|长期|常规|都/.test(text) || progressiveDuration;
  return {
    weekday: weekdays[0],
    durationMin,
    focus: inferFocusFromChinese(activeText.trim() ? activeText : text, durationMin),
    isRecurring,
    progressiveDuration,
  };
}

function extractExplicitWeeklyHoursChange(
  text: string,
  hasExplicitWeekdayRule: boolean,
  mentionedWeekdaysCount: number
): number | null {
  if (hasExplicitWeekdayRule || mentionedWeekdaysCount > 0) return null;
  const m = text.match(
    /(?:每周|周量|周总|总时长|训练量)[^，。；\n]{0,16}?(?:增加到|加到|提高到|调到|调整为|改为|改成|压缩到|减到|降到|控制在|定在|骑|练)?\s*(\d+(?:\.\d+)?)\s*(?:个?小时|h\b)/i
  );
  if (!m) return null;
  const hrs = Math.round(parseFloat(m[1]) * 2) / 2;
  return hrs >= 3 && hrs <= 25 ? hrs : null;
}

function extractExplicitWeekdayCapChange(
  text: string
): { capMin: number; isSingleWeek: boolean } | null {
  if (!/工作日|周中/.test(text)) return null;
  const minM = text.match(
    /(?:工作日|周中)[^，。；\n]{0,20}?(?:不超过|最多|以内|上限|压缩到?|控制在|<=|≤)\s*(\d{2,3})\s*(?:m|min|分钟)/i
  );
  const hrM = text.match(
    /(?:工作日|周中)[^，。；\n]{0,20}?(?:不超过|最多|以内|上限|压缩到?|控制在|<=|≤)\s*(\d+(?:\.\d+)?)\s*(?:h|小时)/i
  );
  const capMin = minM ? parseInt(minM[1], 10) : hrM ? Math.round(parseFloat(hrM[1]) * 60) : null;
  if (!capMin || capMin < 25 || capMin > 150) return null;
  const isSingleWeek =
    /(?:这|本|下)周|第\s*[一二三四五六七八九十\d]+\s*周/.test(text) && !/每周|全周期|所有周|以后/.test(text);
  return { capMin, isSingleWeek };
}

function extractSingleDayCustomIntervalOp(
  text: string,
  weekDays: TrainingPlan['days'],
  mentionedWeekdays: number[]
): PlanRevisionOp | null {
  const intM = text.match(/(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(m|min|分钟|s|秒)/i);
  if (!intM) return null;
  const targetDay =
    (mentionedWeekdays[0] && weekDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
    weekDays.find((d) => d.dayType === 'quality') ||
    weekDays.find((d) => d.dayType !== 'rest' && d.stimulusTag !== 'race_day');
  if (!targetDay) return null;

  const repeat = Math.max(1, Math.min(18, parseInt(intM[1], 10)));
  const rawLen = parseFloat(intM[2]);
  const isSec = /s|秒/i.test(intM[3]);
  const pctM = text.match(/(\d{2,3})\s*%/);
  const rpmM = text.match(/(\d{2,3})\s*rpm/i);
  const onPowerPct = pctM
    ? Math.max(55, Math.min(200, parseInt(pctM[1], 10)))
    : /vo2|摄氧/i.test(text)
      ? 110
      : /无氧/.test(text)
        ? 130
        : /甜区/.test(text)
          ? 88
          : 94;
  const cadence = rpmM
    ? Math.max(55, Math.min(125, parseInt(rpmM[1], 10)))
    : /低踏频|爬坡/.test(text)
      ? 70
      : 90;
  const onSec = isSec ? Math.round(rawLen) : Math.round(rawLen * 60);
  const offSec = onPowerPct >= 106 ? Math.min(240, Math.max(30, Math.round(onSec * 0.75))) : Math.min(300, Math.max(120, Math.round(onSec * 0.35)));
  const category =
    onPowerPct >= 145
      ? 'sprint'
      : onPowerPct >= 121
        ? 'anaerobic'
        : onPowerPct >= 105
          ? 'vo2max'
          : onPowerPct >= 93
            ? 'threshold'
            : onPowerPct >= 84
              ? 'sweetspot'
              : 'tempo';
  const labelPrefix = /低踏频|爬坡/.test(text)
    ? '定制低踏频爬坡'
    : category === 'vo2max'
      ? '定制 VO2max 间歇'
      : category === 'sweetspot'
        ? '定制甜区巡航'
        : '定制专项间歇';
  const unitStr = isSec ? `${Math.round(rawLen)}s` : `${rawLen}m`;

  return {
    op: 'set_custom_workout',
    date: targetDay.date,
    focusNote: text.slice(0, 100),
    workout: {
      name: `${labelPrefix}｜${repeat}×${unitStr} @${onPowerPct}%${rpmM ? ` (${cadence}rpm)` : ''}`,
      category,
      blocks: [
        { type: 'Warmup', durationMin: 12, powerLowPct: 48, powerHighPct: 72, cadence: 90 },
        {
          type: 'IntervalsT',
          repeat,
          onSec,
          offSec,
          onPowerPct,
          offPowerPct: 55,
          cadence,
        },
        { type: 'Cooldown', durationMin: 8, powerLowPct: 60, powerHighPct: 45, cadence: 86 },
      ],
    },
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
  gender?: 'M' | 'F';
  activities?: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  todayYmd?: string;
  locale?: 'zh' | 'en';
}): Promise<{
  mode: 'patch_days' | 'regenerate_with_patch';
  reply: string;
  dayOps: PlanRevisionOp[];
  inputPatch?: Partial<RacePlanInput>;
  live: boolean;
}> {
  const { plan, feedback, ftp, weightKg, locale = 'zh' } = params;
  const isEn = locale === 'en';
  const todayYmd = params.todayYmd || new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const brainCtx = compileCoachContext({
    surface: 'plan_revise',
    todayYmd,
    ftp,
    weightKg,
    gender: params.gender,
    activities: params.activities || [],
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
    customFuelPantry: params.customFuelPantry,
    coachMemory: params.coachMemory,
    coachBrain: params.coachBrain,
    userText: feedback,
    locale,
  });
  const revisePantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      params.customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      locale
    ),
    ftp,
    weightKg,
    locale,
    allowWrite: false,
  });
  const focusWeek = Math.max(1, Math.min(plan.totalWeeks, params.selectedWeek || 1));
  const defaultLongMin = Math.max(120, Math.min(210, Math.round((plan.input.weeklyHours * 0.38 * 60) / 15) * 15));
  const explicitRule = extractExplicitWeekdayDurationRule(feedback, defaultLongMin);
  const stimulusIntent = parseFeedbackStimulusEmphasis(feedback);
  const mentionedWeekdays = parseChineseWeekdayMentions(feedback);
  const explicitWeeklyHours = extractExplicitWeeklyHoursChange(
    feedback,
    Boolean(explicitRule),
    mentionedWeekdays.length
  );
  const explicitWeekdayCap = extractExplicitWeekdayCapChange(feedback);

  const mergeCoachNotesWithWeekdayCap = (existingNotes: string | undefined, capMin: number): string => {
    const cleanClauses = String(existingNotes || '')
      .split(/[；;。\n]+/)
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !/^(?:工作日|周中).*(?:≤|<=|不超过|最多|以内)/.test(s));
    cleanClauses.push(`工作日单次 ≤${capMin}m`);
    return cleanClauses.join('；').slice(0, 260);
  };

  const mentionsWeeklyHours =
    /(?:每周|周量|周总|总时长|每周骑)[^，。；\n]{0,14}\d+(?:\.\d+)?\s*(?:小时|h)|(?:加量|减量|压缩总时长|增加周量|减少周量)/i.test(
      feedback
    ) ||
    (!explicitRule && mentionedWeekdays.length === 0 && /\d+(?:\.\d+)?\s*(?:小时|h)/i.test(feedback));
  const mentionsAvailDaysChange =
    /(?:骑行日|训练日|可骑|能骑|只有.*有空|每周骑\s*\d+\s*天|(?:每|固定)(?:周|星期|礼拜)[一二三四五六日天].*(?:休息|不骑|没空|有空|加一天))/i.test(
      feedback
    );
  const mentionsStrengthChange = /力量/.test(feedback);
  const mentionsDurationWeeks = /\d+\s*周/.test(feedback) && /周期|计划|改成|缩短|延长|共/.test(feedback);
  const mentionsWeekendGroup = /团练|外骑团|车队/.test(feedback);
  const mentionsBackToBack = /背靠背|连练|连续两天|不要背靠背|不连练|隔天|48\s*小时/i.test(feedback);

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

  const gpxPrompt = formatGpxProfileForPrompt(plan.input.gpxProfile, isEn ? 'en' : 'zh');
  const memoryPrompt = isEn
    ? formatEnCoachMemory(params.coachMemory)
    : formatCoachMemoryForPrompt(params.coachMemory);

  const systemPrompt = isEn
    ? [
        'You are CyclingHub’s AI cycling coach surgically revising an existing TrainingPlan based on athlete feedback.',
        'Rules: 1) Only emit fields explicitly requested in inputPatch/dayOps (never echo unchanged fields). 2) For plan-wide stimulus shifts (more VO2max/threshold/sweetspot/climbing/anaerobic/sprint/durability/recovery), use mode="regenerate_with_patch" with inputPatch.stimulusEmphasis and dayOps=[]. 3) For single-day or current-week edits, use mode="patch_days" with set_custom_workout / replace_workout / set_rest / swap_day / scale_week_intensity. 4) Workout titles must match exact block durations/%FTP.',
        `Output ONLY strictly valid JSON (no markdown fences): {"mode":"patch_days|regenerate_with_patch","reply":"Concise English summary (50-95 words)","dayOps":[],"inputPatch":{"stimulusEmphasis":"vo2max|threshold|sweetspot|climbing|anaerobic|sprint|durability|recovery","weeklyHours":number,"availableDays":[1..7],"allowBackToBack":boolean,"coachNotes":"string"}}. Focus week: ${focusWeek}. ${EN_ONLY_GUARD}`,
      ].join('\n')
    : [
    '你是 CyclingHub 的 AI 骑行教练，正在根据车手对【已生成训练计划】的修改意见，进行**精准联动重排**。',
    '核心原则（必须严格执行）：',
    '1. 【只输出本次明确要求修改的项 · 严禁复读未改动的现有参数】',
    '   - 严禁把车手本次未提及的现有 `weeklyHours`、`availableDays`、`weekdayOverrides` 原样抄进 `inputPatch` 或 `dayOps`！',
    '   - 当车手提出【全局刺激偏好调整】（如“我想要更多的 VO2max”、“多排一些阈值课”、“增加甜区”、“多练低踏频爬坡”、“多加无氧/冲刺”、“整体降强度”），必须使用 `mode: "regenerate_with_patch"` 并设置 `inputPatch.stimulusEmphasis`（取值：`vo2max | threshold | sweetspot | climbing | anaerobic | sprint | durability | recovery`），`dayOps` 留空 `[]`，周期引擎会在全周期所有非减量周自动排入阶梯递进的对应主课，同时完整保留车手原有的周固定安排与周时长！',
    '2. 【固定星期几长骑 / 固定时长专项】',
    '   - 仅当车手在本次意见中明确提到固定星期几骑多久/什么专项（如“每周三长骑”、“每周周三固定 3 小时长坡”）时，使用 `op: "set_weekday_rule"`（只传 `weekday`、`durationMin`、`focus`、`label`，严禁塞单一静态 `customWorkout`）。',
    '3. 【单日定制或单周局部微调，标题与 blocks 必须 100% 数值一致】',
    '   - 当车手只针对某一个具体日期或当前单周提出间歇要求（如“把这周六改成 4×8m 90% 68rpm 低踏频爬坡”）时，使用 `mode: "patch_days"` 与 `op: "set_custom_workout"` / `replace_workout` / `set_rest` / `swap_day` / `scale_week_intensity`。',
    '   - 若车手要求将某天换成「GPX 1:1 赛道模拟 / 路书模拟课」且已上传路书，使用 `{ "op": "replace_workout", "date": "YYYY-MM-DD", "targetCategory": "gpx_sim" }`。',
    '   - `set_custom_workout` 字段名规范：`Warmup`/`Cooldown` 用 `{type, durationMin, powerLowPct, powerHighPct}`，`SteadyState` 用 `{type, durationMin, powerPct, cadence}`，`IntervalsT` 用 `{type, repeat, onMin, offMin, onPowerPct, offPowerPct, cadence}`——**标题里写的总时长、组数、%FTP 必须与 `blocks` 严格一致（VO2max 单组 ≤5m、总高强度段 ≤20m）**！',
    '   - 若车手明确要求“周六周日背靠背连练”，设置 `inputPatch.allowBackToBack: true`。',
    '4. 【P0 安全红线高于一切】若下方【主私教大脑】触发了 `(P0_safety)` 否决指令（例如 FTP/20 分钟测试或 A 级赛前 7–10 天内车手想加练大重量保加利亚分腿蹲/单腿强离心），reply 必须明确、果断地劝阻（解释 3–5 天延迟性酸痛 DOMS 与神经募集下降会直接污染测试瓦数，建议挪到测试后再练），严禁批准或妥协！同时照常在 `dayOps` 中执行车手明确要求的其他安全排期改动（如把出差的周五改为 `set_rest`）。',
    '5. 回复（75-165字）必须实事求是，直接说明本次新增/修改的课程以及任何触发的 P0 安全红线劝阻。所有日期严格使用给定排期里的 YYYY-MM-DD（当前焦点第 ' +
      focusWeek +
      ' 周）。',
    '严格只输出合法 JSON 对象（不要 markdown 代码块或额外解释；未修改的 inputPatch 字段一律省略不要写！）：',
    '{',
    '  "mode": "patch_days 或 regenerate_with_patch",',
    '  "reply": "给车手的简明修改说明（70-140字）",',
    '  "dayOps": [],',
    '  "inputPatch": {',
    '    "stimulusEmphasis": "可选: vo2max | threshold | sweetspot | climbing | anaerobic | sprint | durability | recovery",',
    '    "weeklyHours": "可选 number: 仅当车手明确要求改每周总小时数时填写",',
    '    "availableDays": "可选 number[]: 仅当车手明确要求改每周可骑星期几时填写",',
    '    "allowBackToBack": "可选 boolean: 仅当车手明确提及背靠背/隔天要求时填写",',
    '    "weekdayOverrides": "可选 object: 仅当车手本次新增或修改某星期固定规则时填写",',
    '    "coachNotes": "可选 string: 合并后的长期偏好简述"',
    '  }',
    '}',
  ].join('\n');

  const userPrompt = isEn
    ? [
        `Plan: "${plan.input.raceName}" (${plan.totalWeeks}w, ${plan.input.weeklyHours} h/wk, days ${plan.input.availableDays
          .map((w) => WEEKDAY_EN_LIST[w])
          .join('/')})`,
        `Athlete: FTP ${ftp}W, weight ${weightKg}kg`,
        brainCtx.promptBriefEn,
        plan.input.coachNotes ? `Notes: ${plan.input.coachNotes}` : '',
        gpxPrompt,
        memoryPrompt,
        `Viewing Week ${focusWeek}`,
        `Schedule:\n${scheduleLines}`,
        `Feedback: ${feedback.trim()}`,
      ]
        .filter(Boolean)
        .join('\n')
    : [
    `当前计划：「${plan.input.raceName}」（共 ${plan.totalWeeks} 周，每周 ${plan.input.weeklyHours}h，骑行日 ${plan.input.availableDays
      .map((w) => WEEKDAY_ZH_LIST[w])
      .join('、')}）`,
    `车手参数：FTP ${ftp}W，体重 ${weightKg}kg`,
    brainCtx.promptBriefZh,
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
    maxTokens: 3200,
    timeoutMs: 28000,
    reasoningEffort: 'low',
    tools: revisePantryRuntime.tools,
    onToolCall: revisePantryRuntime.execute,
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
  const validStimulusEmphases = new Set<PlanStimulusEmphasis>([
    'vo2max',
    'threshold',
    'sweetspot',
    'climbing',
    'anaerobic',
    'sprint',
    'durability',
    'recovery',
  ]);

  const mergeCoachNotesForStimulus = (existingNotes: string | undefined, emphasis: PlanStimulusEmphasis): string => {
    const label = STIMULUS_EMPHASIS_LABELS[emphasis];
    const cleanClauses = String(existingNotes || '')
      .split(/[；;。\n]+/)
      .map((s) => s.trim())
      .filter(
        (s) =>
          Boolean(s) &&
          !/^(?:提高|增加|更多|强化|侧重).*训练占比$/.test(s)
      );
    cleanClauses.push(`提高 ${label} 训练占比`);
    return cleanClauses.join('；').slice(0, 260);
  };

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const first = cleaned.indexOf('{');
      const last = cleaned.lastIndexOf('}');
      if (first >= 0 && last > first) {
        const parsed = JSON.parse(cleaned.slice(first, last + 1));
        let mode: 'patch_days' | 'regenerate_with_patch' =
          parsed.mode === 'regenerate_with_patch' ? 'regenerate_with_patch' : 'patch_days';

        const dayOps: PlanRevisionOp[] = [];
        if (Array.isArray(parsed.dayOps)) {
          for (const raw of parsed.dayOps) {
            if (!raw || typeof raw !== 'object') continue;
            if (raw.op === 'set_weekday_rule') {
              const wd = Math.round(Number(raw.weekday));
              const dur = Math.round(Number(raw.durationMin));
              const applyWeeks = Array.isArray(raw.applyWeeks)
                ? raw.applyWeeks.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1)
                : undefined;
              // Guard against prompt-pollution / re-echoing an unchanged weekday rule that the user never mentioned!
              const userMentionedThisWd =
                explicitRule?.weekday === wd || mentionedWeekdays.includes(wd) || /周末|长骑/.test(feedback);
              if (!userMentionedThisWd) continue;
              const normalizedFocus = VALID_RULE_FOCUSES.has(String(raw.focus)) ? raw.focus : undefined;
              const existingRule = plan.input.weekdayOverrides?.[wd];
              if (
                (!applyWeeks || applyWeeks.length === 0) &&
                existingRule &&
                existingRule.durationMin === dur &&
                existingRule.focus === normalizedFocus
              ) {
                continue;
              }
              if (wd >= 1 && wd <= 7 && dur >= 25 && dur <= 360) {
                dayOps.push({
                  op: 'set_weekday_rule',
                  weekday: wd,
                  durationMin: dur,
                  focus: normalizedFocus,
                  label: typeof raw.label === 'string' ? raw.label.slice(0, 44) : undefined,
                  customWorkout:
                    raw.customWorkout && Array.isArray(raw.customWorkout.blocks)
                      ? raw.customWorkout
                      : undefined,
                  applyWeeks,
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
          if (
            mentionsWeeklyHours &&
            typeof rp.weeklyHours === 'number' &&
            rp.weeklyHours >= 3 &&
            rp.weeklyHours <= 25
          ) {
            const roundedHours = Math.round(rp.weeklyHours * 2) / 2;
            if (roundedHours !== plan.input.weeklyHours) {
              patch.weeklyHours = roundedHours;
            }
          }
          if ((mentionsAvailDaysChange || explicitRule?.isRecurring) && Array.isArray(rp.availableDays)) {
            const days = Array.from(
              new Set(rp.availableDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
            ).sort((a, b) => a - b) as number[];
            const prevDays = [...(plan.input.availableDays || [])].sort((a, b) => a - b);
            if (days.length >= 2 && JSON.stringify(days) !== JSON.stringify(prevDays)) {
              patch.availableDays = days;
            }
          }
          if (mentionsStrengthChange && Array.isArray(rp.strengthDays)) {
            const sDays = Array.from(
              new Set(rp.strengthDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
            ).sort((a, b) => a - b) as number[];
            const prevSDays = [...(plan.input.strengthDays || [])].sort((a, b) => a - b);
            if (JSON.stringify(sDays) !== JSON.stringify(prevSDays)) {
              patch.strengthDays = sDays;
            }
          }
          if (
            mentionsWeekendGroup &&
            typeof rp.weekendHardRide === 'boolean' &&
            rp.weekendHardRide !== plan.input.weekendHardRide
          ) {
            patch.weekendHardRide = rp.weekendHardRide;
          }
          if (
            mentionsBackToBack &&
            typeof rp.allowBackToBack === 'boolean' &&
            rp.allowBackToBack !== plan.input.allowBackToBack
          ) {
            patch.allowBackToBack = rp.allowBackToBack;
          }
          if (
            mentionsDurationWeeks &&
            typeof rp.durationWeeks === 'number' &&
            rp.durationWeeks >= 3 &&
            rp.durationWeeks <= 16 &&
            Math.round(rp.durationWeeks) !== plan.totalWeeks
          ) {
            patch.durationWeeks = Math.round(rp.durationWeeks);
          }
          if (validStimulusEmphases.has(rp.stimulusEmphasis)) {
            patch.stimulusEmphasis = rp.stimulusEmphasis;
          }
          if (rp.weekdayOverrides && typeof rp.weekdayOverrides === 'object') {
            const cleanOverrides: Record<number, WeekdayTrainingRule> = {};
            for (const [k, val] of Object.entries(rp.weekdayOverrides as Record<string, any>)) {
              const wd = Number(k);
              const dur = Math.round(Number(val?.durationMin));
              const userMentionedWd = explicitRule?.weekday === wd || mentionedWeekdays.includes(wd);
              if (!userMentionedWd) continue;
              if (Number.isInteger(wd) && wd >= 1 && wd <= 7 && Number.isFinite(dur) && dur >= 25 && dur <= 360) {
                const focus = VALID_RULE_FOCUSES.has(String(val?.focus)) ? val.focus : undefined;
                const prevOv = plan.input.weekdayOverrides?.[wd];
                if (prevOv && prevOv.durationMin === dur && prevOv.focus === focus) continue;
                cleanOverrides[wd] = {
                  durationMin: dur,
                  focus,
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

        // Truthfulness Guardrail A0: if user explicitly asks for a GPX 1:1 route simulation on a day when GPX exists,
        // guarantee authentic physics-backed `targetCategory: 'gpx_sim'` instead of an improvised generic block!
        if (
          plan.input.gpxProfile &&
          /gpx|赛道模拟|1\s*[:：]\s*1.*模拟|路书模拟/i.test(feedback) &&
          !explicitRule?.isRecurring
        ) {
          const wkM = feedback.match(/第\s*(\d+)\s*周/);
          const targetWk = wkM
            ? Math.max(1, Math.min(plan.totalWeeks, Number(wkM[1])))
            : focusWeek;
          const wkDays = plan.days.filter(
            (d) => d.weekIndex === targetWk && d.stimulusTag !== 'race_day' && d.stimulusTag !== 'milestone_retest'
          );
          const gpxDay =
            (mentionedWeekdays[0] && wkDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
            wkDays.find((d) => d.dayType === 'long') ||
            wkDays.find((d) => d.weekday >= 6 && d.dayType !== 'rest') ||
            wkDays[0];
          if (gpxDay) {
            mode = 'patch_days';
            const filtered = dayOps.filter((op) => !('date' in op && op.date === gpxDay.date));
            dayOps.length = 0;
            dayOps.push(
              ...filtered,
              {
                op: 'replace_workout',
                date: gpxDay.date,
                targetCategory: 'gpx_sim',
                focusNote: '按你的要求替换为 GPX 路书 1:1 全程赛道模拟课',
              }
            );
          }
        }

        // Truthfulness Guardrail A: if user explicitly requested a global stimulus emphasis (e.g. "我想要更多的vo2max"),
        // ALWAYS enact `stimulusEmphasis` via `regenerate_with_patch` so workouts across every week visibly update!
        if (stimulusIntent?.isGlobal) {
          mode = 'regenerate_with_patch';
          inputPatch = {
            ...(inputPatch || {}),
            stimulusEmphasis: stimulusIntent.emphasis,
            coachNotes: mergeCoachNotesForStimulus(
              inputPatch?.coachNotes || plan.input.coachNotes,
              stimulusIntent.emphasis
            ),
          };
        } else if (stimulusIntent && !stimulusIntent.isGlobal && mode === 'patch_days' && dayOps.length === 0) {
          const weekDays = plan.days.filter((d) => d.weekIndex === focusWeek);
          const targetDay =
            (mentionedWeekdays[0] && weekDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
            weekDays.find((d) => d.dayType === 'quality') ||
            weekDays.find((d) => d.dayType !== 'rest' && d.stimulusTag !== 'race_day');
          if (targetDay) {
            const mappedCat =
              stimulusIntent.emphasis === 'climbing'
                ? 'threshold'
                : stimulusIntent.emphasis === 'durability'
                  ? 'sweetspot'
                  : stimulusIntent.emphasis;
            dayOps.push({
              op: 'replace_workout',
              date: targetDay.date,
              targetCategory: mappedCat,
              durationMin: targetDay.workout ? Math.round(targetDay.workout.duration_seconds / 60) : 65,
              focusNote: feedback.trim().slice(0, 90),
            });
          }
        }

        // Truthfulness Guardrail B: if user explicitly requested a weekday + duration (or canceled an override!),
        // ensure it is ALWAYS enacted in dayOps / weekdayOverrides!
        if (explicitRule) {
          if (explicitRule.removeOverride) {
            mode = 'regenerate_with_patch';
            const nextOv = { ...(plan.input.weekdayOverrides || {}) };
            delete nextOv[explicitRule.weekday];
            inputPatch = {
              ...(inputPatch || {}),
              weekdayOverrides: nextOv,
            };
          } else {
            const hasMatchingRuleOp = dayOps.some(
              (op) => op.op === 'set_weekday_rule' && op.weekday === explicitRule.weekday
            );
            if (mode === 'regenerate_with_patch') {
              inputPatch = inputPatch || {};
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
        }

        // Truthfulness Guardrail C: explicit weeklyHours & multi-week weekday duration caps
        if (explicitWeeklyHours !== null && explicitWeeklyHours !== plan.input.weeklyHours) {
          mode = 'regenerate_with_patch';
          inputPatch = { ...(inputPatch || {}), weeklyHours: explicitWeeklyHours };
        }
        if (explicitWeekdayCap && !explicitWeekdayCap.isSingleWeek) {
          mode = 'regenerate_with_patch';
          inputPatch = {
            ...(inputPatch || {}),
            coachNotes: mergeCoachNotesWithWeekdayCap(
              inputPatch?.coachNotes || plan.input.coachNotes,
              explicitWeekdayCap.capMin
            ),
          };
        }

        // Truthfulness Guardrail D: if user explicitly wrote an exact single-day NxMm interval formula
        // (e.g. "把这周六改成 2×25m 88% 甜区巡航"), never let a generic `replace_workout` discard their exact NxMm prescription!
        const weekDaysForGuard = plan.days.filter((d) => d.weekIndex === focusWeek);
        const exactCustomOp =
          !stimulusIntent?.isGlobal
            ? extractSingleDayCustomIntervalOp(feedback, weekDaysForGuard, mentionedWeekdays)
            : null;
        if (exactCustomOp && exactCustomOp.op === 'set_custom_workout') {
          const hasCustomOnDate = dayOps.some(
            (op) => op.op === 'set_custom_workout' && op.date === exactCustomOp.date
          );
          if (!hasCustomOnDate) {
            mode = 'patch_days';
            const filtered = dayOps.filter(
              (op) => !(op.op === 'replace_workout' && op.date === exactCustomOp.date)
            );
            dayOps.length = 0;
            dayOps.push(...filtered, exactCustomOp);
          }
        }

        if ((mode === 'patch_days' && dayOps.length > 0) || (mode === 'regenerate_with_patch' && inputPatch)) {
          return {
            mode,
            reply:
              typeof parsed.reply === 'string' && parsed.reply.trim()
                ? parsed.reply.trim()
                : isEn
                  ? 'Updated your workouts and daily nutrition targets based on your feedback.'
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

  // Deterministic revision fallback so feedback ALWAYS works cleanly even without LLM
  if (explicitRule?.removeOverride) {
    const nextOv = { ...(plan.input.weekdayOverrides || {}) };
    delete nextOv[explicitRule.weekday];
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? `Removed the fixed ${WEEKDAY_EN_LIST[explicitRule.weekday]} ride rule and rebalanced the weekly load and nutrition targets.`
        : `已取消每${WEEKDAY_ZH_LIST[explicitRule.weekday]}的固定长骑绑定，全周期恢复为灵活均衡排课并同步重算前后训练日负荷与营养预算。`,
      dayOps: [],
      inputPatch: { weekdayOverrides: nextOv },
      live: false,
    };
  }
  if (explicitWeeklyHours !== null && explicitWeeklyHours !== plan.input.weeklyHours) {
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? `Adjusted weekly training volume to ${explicitWeeklyHours}h across the plan while preserving ≥48h recovery between quality sessions.`
        : `已将全周期每周目标训练量调整为 ${explicitWeeklyHours} 小时，有氧容量与周末长骑已按新周量重新平衡，高强度间歇严格保持合理刺激上限与 ≥48h 恢复间隔。`,
      dayOps: [],
      inputPatch: { weeklyHours: explicitWeeklyHours },
      live: false,
    };
  }
  if (explicitWeekdayCap && !explicitWeekdayCap.isSingleWeek) {
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? `Capped Mon–Fri weekday sessions at ${explicitWeekdayCap.capMin} min across the plan and shifted endurance volume to the weekend.`
        : `已将全周期周中工作日（周一至周五）单次骑行严格压缩至 ${explicitWeekdayCap.capMin} 分钟以内，保留高效率核心主课并将有氧耐力合理分配至周末。`,
      dayOps: [],
      inputPatch: {
        coachNotes: mergeCoachNotesWithWeekdayCap(plan.input.coachNotes, explicitWeekdayCap.capMin),
      },
      live: false,
    };
  }
  if (stimulusIntent?.isGlobal) {
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? `Increased ${STIMULUS_EMPHASIS_EN_LABELS[stimulusIntent.emphasis]} focus across the plan with progressive intervals and ≥48h recovery spacing.`
        : `已按你的意见提高全周期「${stimulusIntent.labelZh}」主课占比：在基础期、强化期与模拟期排入随周阶梯递进的 ${stimulusIntent.labelZh} 专项间歇，同时严格保持高强度课 ≥48 小时恢复间隔并保留你原有的固定训练习惯。`,
      dayOps: [],
      inputPatch: {
        stimulusEmphasis: stimulusIntent.emphasis,
        coachNotes: mergeCoachNotesForStimulus(plan.input.coachNotes, stimulusIntent.emphasis),
      },
      live: false,
    };
  }
  const txt = feedback.trim();
  if (mentionsBackToBack) {
    const enableB2B = !/不要|不连练|隔天|避免连续/.test(txt);
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? enableB2B
          ? 'Enabled back-to-back 2-day overload blocks (Day 1 quality + Day 2 fatigued endurance, followed by recovery).'
          : 'Restored ≥48h recovery spacing between hard sessions.'
        : enableB2B
          ? '已为你开启双日背靠背负荷块模式：首日安排高强度质量主课、次日衔接疲劳态稳态续航，随后强制留出恢复窗口（严禁连续3天高负荷及破坏赛前72h减量）。'
          : '已恢复高强度课至少间隔 48 小时的标准恢复保护，避免连续高负荷叠加。',
      dayOps: [],
      inputPatch: { allowBackToBack: enableB2B },
      live: false,
    };
  }

  const weekDays = plan.days.filter((d) => d.weekIndex === focusWeek);
  const dayOps: PlanRevisionOp[] = [];
  const singleDayCustomOp = extractSingleDayCustomIntervalOp(txt, weekDays, mentionedWeekdays);

  if (singleDayCustomOp) {
    dayOps.push(singleDayCustomOp);
  } else if (explicitRule) {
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
      (plan.input.gpxProfile.estimatedFinishMin > 95
        ? weekDays.find((d) => d.dayType === 'long')
        : undefined) ||
      weekDays.find((d) => d.dayType === 'quality') ||
      weekDays.find((d) => d.dayType !== 'rest');
    if (qTarget) {
      dayOps.push({
        op: 'replace_workout',
        date: qTarget.date,
        targetCategory: 'gpx_sim',
        focusNote: '按你的要求排入 GPX 1:1 全程赛道模拟课',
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
  } else if (/降|轻松|太难|太累|太狠|减量|easier|lighter|too hard|reduce|fatigue|tired/i.test(txt)) {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'easier' });
  } else if (/加难|太轻|太简单|加强度|狠一点|harder|tougher|more intense/i.test(txt)) {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'harder' });
  } else {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'easier' });
  }

  return {
    mode: 'patch_days',
    reply: isEn
      ? explicitRule
        ? `Updated ${explicitRule.isRecurring ? 'weekly ' : `Week ${focusWeek} `}${WEEKDAY_EN_LIST[explicitRule.weekday]} to ${explicitRule.durationMin} min progressive structure and rebalanced adjacent recovery days and nutrition budgets.`
        : `Got it — rebalanced Week ${focusWeek} workouts, recovery spacing, and daily nutrition budgets.`
      : explicitRule
      ? `已将${explicitRule.isRecurring ? '每周' : `第 ${focusWeek} 周`}${WEEKDAY_ZH_LIST[explicitRule.weekday]}排为${
          explicitRule.progressiveDuration
            ? '随周期递进的长距离主课'
            : ` ${
                explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
                  ? `${explicitRule.durationMin / 60} 小时`
                  : `${explicitRule.durationMin} 分钟`
              }周期递进课表（每周结构随阶段进阶不重复）`
        }，并已全局联动重排全周前后相邻训练日（相邻日自动转为恢复/轻激活、高强度质量课拉开 ≥48h 间距、同步重算每日营养预算）。`
      : `收到你的意见，已联动重排第 ${focusWeek} 周课表与前后相邻训练日的强度恢复节奏，并同步更新了每日热量与碳水预算。`,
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
  audit90d?: TrainingAudit30d,
  locale: 'zh' | 'en' = 'zh'
): Promise<PlanRevisionOp[]> {
  const isEn = locale === 'en';
  const hasCustomIntent = Boolean(
    plan.input.coachNotes?.trim() ||
      plan.input.gpxProfile ||
      plan.input.goalMode === 'improvement' ||
      plan.input.goalMode === 'weekly_free'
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
    .map((d) =>
      isEn
        ? `- date="${d.date}" (W${d.weekIndex} ${WEEKDAY_EN_LIST[d.weekday]}, ${d.phase}, target ~${Math.round((d.workout?.duration_seconds || 3600) / 60)}m)`
        : `- date="${d.date}" (W${d.weekIndex} ${WEEKDAY_ZH_LIST[d.weekday]}, ${d.phase}, 目标时长约 ${Math.round(
            (d.workout?.duration_seconds || 3600) / 60
          )}m, 当前参考课="${d.title}", 目的="${d.purpose}")`
    )
    .join('\n');

  const gpxText = formatGpxProfileForPrompt(plan.input.gpxProfile, locale);
  const limiterText = audit90d?.abilityProfile
    ? isEn
      ? `90d profile: ${audit90d.abilityProfile.riderTypeEn || 'All-Rounder'}, strength ${DIM_EN_SHORT[audit90d.abilityProfile.strength.key] || audit90d.abilityProfile.strength.key}, #1 limiter ${DIM_EN_SHORT[audit90d.abilityProfile.limiter.key] || audit90d.abilityProfile.limiter.key}`
      : `90天画像：${audit90d.abilityProfile.riderType}，优势 ${audit90d.abilityProfile.strength.shortLabel}，第一短板 ${audit90d.abilityProfile.limiter.label}`
    : '';

  const res = await callStepFunChat({
    system: isEn
      ? [
          'You are a CyclingHub workout architect. Compose 2–3 bespoke native %FTP workouts tailored to the athlete’s goal, GPX climbs, and 90d limiter.',
          'Requirements: 1) Clear English workout name matching exact block durations and %FTP (e.g., "Low-Cadence Climb Sweet Spot | 3×14m @ 88% (70rpm)"). 2) Standard blocks: Warmup/Cooldown {"type":"Warmup","durationMin":10,"powerLowPct":50,"powerHighPct":70}, SteadyState {"type":"SteadyState","durationMin":60,"powerPct":68,"cadence":90}, IntervalsT {"type":"IntervalsT","repeat":3,"onMin":12,"offMin":4,"onPowerPct":90,"offPowerPct":56,"cadence":72}. Total duration within ±10 min of target. 3) Crisp 2-sentence English coach note in description. 4) Output ONLY strictly valid JSON: {"customDays":[{"date":"YYYY-MM-DD","focusNote":"1-line rationale","workout":{"name":"...","description":"...","category":"sweetspot|threshold|vo2max|endurance|tempo|anaerobic|sprint","blocks":[...]}}]}.',
          EN_ONLY_GUARD,
        ].join('\n')
      : [
      '你是 CyclingHub 功率训练课表编排师。请根据车手的具体目标、GPX 路书地形、90 天短板和个人诉求，为下面 2–3 个核心训练日原创编排专属的原生 `%FTP` 结构化课表（现有参考课仅作时长与结构参考，请完全以车手需求为第一优先）。',
      '要求：',
      '1. 每节课使用清晰的中文名称（含组数/强度/踏频亮点，如「高山低踏频爬坡甜区｜3×14m @ 88% (70rpm)」），且标题中的总时长、组数与 %FTP 必须与下方 blocks 严格一致！',
      '2. blocks 必须严格使用标准字段名：Warmup/Cooldown 用 `{"type":"Warmup","durationMin":10,"powerLowPct":50,"powerHighPct":70}`，SteadyState 用 `{"type":"SteadyState","durationMin":60,"powerPct":68,"cadence":90}`，IntervalsT 用 `{"type":"IntervalsT","repeat":3,"onMin":12,"offMin":4,"onPowerPct":90,"offPowerPct":56,"cadence":72}`；总时长严格贴合对应 slot 的目标时长（±10 分钟内）；',
      '3. 每节课的 workout.description 必须是车手一眼能看懂的 2–3 句中文教练笔记（严禁英文或空洞套话），格式如：「周期第X天（第W周·阶段名）｜本周质量课 #1（若力量同日需点明 + 力量同日）。主课执行 3×15m @98% (206 W) 持续阈值，共 45 分钟 Z4 推高 FTP 上限。建议第 1 组微控瓦数（若力量同日则提示先骑车、隔 4 小时以上再练力量且下肢留 1–2 次余力不力竭），骑后立刻补碳水与蛋白。」；',
      '4. 严格只输出合法 JSON：{"customDays":[{"date":"YYYY-MM-DD","focusNote":"一句说明为何按车手需求这样编排","workout":{"name":"...","description":"...","category":"sweetspot|threshold|vo2max|endurance|tempo|anaerobic|sprint","blocks":[...]}}]}',
    ].join('\n'),
    user: isEn
      ? [
          `Plan: ${plan.input.raceName} (${plan.input.goalMode || 'race'})`,
          `Athlete: FTP ${plan.input.ftp}W, weight ${plan.input.weightKg}kg`,
          limiterText,
          plan.input.coachNotes ? `Constraints: ${plan.input.coachNotes}` : '',
          gpxText,
          `Target slots:\n${slotLines}`,
        ]
          .filter(Boolean)
          .join('\n')
      : [
      `计划名称：${plan.input.raceName}（${
        plan.input.goalMode === 'weekly_free'
          ? '本周自由排课'
          : plan.input.goalMode === 'improvement'
            ? '个人短板提升'
            : '赛事/赛段备赛'
      }）`,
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

export interface DailyCoachChatLlmOutput {
  intent: CoachChatMessage['intent'];
  reply: string;
  mealLog: {
    slot: MealSlot;
    rawText: string;
    items: FoodItemEstimate[];
    note: string;
  } | null;
  micronutrientLogs: LlmMicronutrientLog[];
  saveCustomFood: LlmSaveCustomFood | null;
  reminderOps: LlmReminderOp[];
  dietaryAvoidances: string[];
  strengthLog: LlmStrengthLog | null;
  calendarOps: LlmCalendarOp[];
  recommendedWorkoutId: string | null;
  recommendedTargetDay: 'today' | 'tomorrow' | null;
  memoryNoteToAppend: string | null;
  memoryPatch?: Partial<CoachMemoryProfile> | null;
  memoryOps?: CoachMemoryOp[];
  updatedFuelPantry?: CustomFuelProduct[];
  fuelPantryToolCalls?: FuelPantryToolInvocation[];
  live: boolean;
  model: string;
}

const DAILY_CHAT_JSON_KEYS = [
  'intent',
  'reply',
  'mealLog',
  'micronutrientLogs',
  'saveCustomFood',
  'reminderOps',
  'dietaryAvoidances',
  'strengthLog',
  'calendarOps',
  'recommendedWorkoutId',
  'recommendedTargetDay',
  'memoryNoteToAppend',
] as const;

function unescapeLooseJsonString(raw: string): string {
  return raw
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim();
}

export interface ParsedDailyCoachChatResult {
  parsed: Record<string, any>;
  mode: 'strict_json' | 'rescued_json' | 'natural_text';
}

/**
 * Resilient parser for `generateDailyCoachChatReply` LLM responses:
 * 1) Strict `JSON.parse` when valid JSON object is returned.
 * 2) Rescue extraction when model leaves unescaped double quotes inside `"reply"`
 *    or slightly malforms trailing JSON fields.
 * 3) Direct natural-language passthrough when model answers in plain prose without JSON.
 */
export function parseDailyCoachChatLlmOutput(rawText: string): ParsedDailyCoachChatResult | null {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json|text|markdown)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return null;

  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) {
    const candidate = cleaned.slice(first, last + 1);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const replyStr = typeof (parsed as any).reply === 'string' ? (parsed as any).reply.trim() : '';
        if (replyStr) {
          return { parsed: parsed as Record<string, any>, mode: 'strict_json' };
        }
      }
    } catch {
      // Fall through to loose JSON field rescue
    }

    // Attempt 2a: unescaped inner quotes — capture until next top-level known key or closing brace
    const nextKeyPattern = DAILY_CHAT_JSON_KEYS.filter((k) => k !== 'reply').join('|');
    const looseRe = new RegExp(
      `"reply"\\s*:\\s*"([\\s\\S]*?)"\\s*(?:,\\s*"(?:${nextKeyPattern})"\\s*:|\\s*}\\s*$)`,
      'i'
    );
    const looseMatch = candidate.match(looseRe);
    let rescuedReply = looseMatch ? unescapeLooseJsonString(looseMatch[1]) : '';

    // Attempt 2b: fallback to standard escaped JSON string match for "reply"
    if (!rescuedReply) {
      const strictReplyMatch = candidate.match(/"reply"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (strictReplyMatch) rescuedReply = unescapeLooseJsonString(strictReplyMatch[1]);
    }

    if (rescuedReply && rescuedReply.length >= 2) {
      const intentMatch = candidate.match(
        /"intent"\s*:\s*"(meal_log|ride_review|workout_recommend|plan_adjust|general_coach)"/
      );
      const memMatch = candidate.match(/"memoryNoteToAppend"\s*:\s*"((?:\\.|[^"\\])*)"/);
      return {
        parsed: {
          intent: intentMatch ? intentMatch[1] : 'general_coach',
          reply: rescuedReply,
          ...(memMatch ? { memoryNoteToAppend: unescapeLooseJsonString(memMatch[1]) } : {}),
        },
        mode: 'rescued_json',
      };
    }

    // Text looked like malformed JSON with no recoverable reply — do not dump broken braces to user
    return null;
  }

  // Attempt 3: clean natural-language reply (no JSON wrapper at all)
  const looksLikeBrokenJson =
    /^\s*[{[]/.test(cleaned) ||
    /"(?:mealLog|micronutrientLogs|calendarOps|recommendedWorkoutId|memoryNoteToAppend)"\s*:/.test(
      cleaned
    );
  if (!looksLikeBrokenJson && cleaned.length >= 6) {
    return {
      parsed: {
        intent: 'general_coach',
        reply: cleaned.slice(0, 1200),
      },
      mode: 'natural_text',
    };
  }

  return null;
}

/**
 * Single-call conversational Daily AI Coach engine with LLM-first structured actions
 * (meal logging, micronutrient logging, combo/food-library saving, supplement reminders,
 * dietary avoidances, and strength logging). Powered by the unified Coach Brain.
 */
export async function generateDailyCoachChatReply(params: {
  message: string;
  todayYmd: string;
  localHour: number;
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  isPro: boolean;
  recentActivities: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
  customFoods?: CustomFoodItem[];
  customFuelPantry?: CustomFuelProduct[] | null;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  dashboard: DailyNutritionDashboard | null;
  todayPlannedTitle?: string | null;
  todayPlannedWorkout?: Workout | null;
  todayPlannedSummary?: string | null;
  tomorrowWorkoutTitle?: string | null;
  tomorrowWorkoutObj?: Workout | null;
  tomorrowWorkoutSummary?: string | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  history: CoachChatMessage[];
  candidateWorkouts: Workout[];
  locale?: 'zh' | 'en';
}): Promise<DailyCoachChatLlmOutput> {
  const {
    message,
    todayYmd,
    localHour,
    ftp,
    weightKg,
    gender,
    isPro,
    recentActivities,
    wellnessRecent,
    strengthActivities,
    nutritionLogs,
    micronutrientLogs,
    customFoods,
    customFuelPantry,
    scheduledWorkouts,
    activePlan,
    dashboard,
    todayPlannedTitle,
    todayPlannedWorkout,
    todayPlannedSummary,
    tomorrowWorkoutTitle,
    tomorrowWorkoutObj,
    tomorrowWorkoutSummary,
    coachMemory,
    coachBrain,
    history,
    candidateWorkouts,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';

  // Deterministic zero-miss extraction of user corrections, weekly strength days, chrono habits, and DOMS follow-ups
  const detMem = extractDeterministicMemoryOps({
    userMessage: message,
    todayYmd,
    existingStrengthDays: coachMemory?.strengthDays,
    sourcePlugin: 'brain:daily-chat',
  });

  const brainCtx = compileCoachContext({
    surface: 'daily_chat',
    todayYmd,
    ftp,
    weightKg,
    gender,
    activities: recentActivities,
    wellnessRecent,
    strengthActivities,
    nutritionLogs,
    micronutrientLogs,
    todayDashboard: dashboard,
    customFuelPantry,
    coachMemory,
    coachBrain,
    userText: message,
    localHour,
    todayPlannedTitle,
    locale,
  });

  const chatPantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      locale
    ),
    ftp,
    weightKg,
    locale,
    allowWrite: true,
  });

  const rawChatRecovery = computeRecoveryCapacityProfile(recentActivities, todayYmd, ftp);
  const recovery = {
    ...rawChatRecovery,
    load: {
      ...rawChatRecovery.load,
      ctl: brainCtx.dossier.baselines.ctl,
      atl: brainCtx.dossier.baselines.atl,
      tsb: brainCtx.dossier.baselines.tsb,
      formPct:
        brainCtx.dossier.baselines.ctl >= 5
          ? Math.round((brainCtx.dossier.baselines.tsb / brainCtx.dossier.baselines.ctl) * 100)
          : rawChatRecovery.load.formPct,
      acwr:
        brainCtx.dossier.baselines.ctl >= 5
          ? Math.round((brainCtx.dossier.baselines.atl / brainCtx.dossier.baselines.ctl) * 100) / 100
          : rawChatRecovery.load.acwr,
    },
  };
  const mealHint = detectMealLogIntent(message);
  const defaultSlot = inferMealSlotFromText(message, localHour);

  const sortedRides = [...recentActivities].sort((a, b) => {
    const dCmp = b.date.localeCompare(a.date);
    if (dCmp !== 0) return dCmp;
    return (b.startEpochSec || 0) - (a.startEpochSec || 0);
  });
  const latestRide = sortedRides[0] || null;
  const latestRideWins = latestRide ? detectRideExecutionWins(latestRide, sortedRides, ftp) : null;
  const latestRideWinsLine =
    latestRideWins && latestRideWins.wins.length > 0
      ? isEn
        ? `\nEarned Execution Wins on Latest Ride (amplify warmly when discussing training!): ${latestRideWins.wins
            .map((w) => `${w.badgeEn} (${w.praiseEn})`)
            .join('; ')}`
        : `\n最近一场实测高光（聊到训练表现时务必拿着具体数字放大肯定、给足情绪价值！）：${latestRideWins.wins
            .map((w) => `【${w.badgeZh}】${w.praiseZh}`)
            .join('；')}`
      : '';
  const latestRideDetail = latestRide
    ? `${formatLatestRideDetailForPrompt(latestRide, ftp, locale)}${latestRideWinsLine}`
    : '';
  const priorRidesSummary = sortedRides
    .slice(1, 6)
    .map((a) => {
      const durMin = Math.round((a.movingSec || 0) / 60);
      const hrPart = a.avgHr ? `, HR ${Math.round(a.avgHr)}bpm` : '';
      const dec =
        typeof a.decouplingPct === 'number' && Number.isFinite(a.decouplingPct)
          ? `, dec ${Math.round(a.decouplingPct * 10) / 10}%`
          : '';
      return `- ${a.date} "${a.name}" (${durMin}m, ${a.distanceKm}km, NP ${Math.round(a.npWatts || a.avgWatts)}W, IF ${a.intensityFactor.toFixed(2)}, ${Math.round(a.tss || 0)} TSS, ${Math.round(a.workKj || 0)} kJ${hrPart}${dec})`;
    })
    .join('\n');

  const recoveryContext = formatRecoveryCapacityForPrompt(recovery, wellnessRecent, locale);

  const historyLines = history
    .slice(-6)
    .map((m) => {
      const tags: string[] = [];
      if (m.loggedMeal) {
        if (m.loggedMeal.undone) {
          tags.push('[Note: meal undone by user]');
        } else {
          const itemNames = (m.loggedMeal.items || []).map((i) => i.name).join('、') || m.loggedMeal.rawText;
          tags.push(
            `[Logged meal: ${itemNames} | ${m.loggedMeal.totalKcal}kcal C${m.loggedMeal.carbG}g P${m.loggedMeal.proteinG}g F${m.loggedMeal.fatG}g]`
          );
        }
      }
      if (m.loggedMicronutrients && !m.loggedMicronutrients.undone && m.loggedMicronutrients.entries.length > 0) {
        tags.push(
          `[Logged supplements: ${m.loggedMicronutrients.entries
            .map((e) => `${e.key} ${e.amountText}`)
            .join(', ')}]`
        );
      }
      if (m.savedCustomFood) {
        tags.push(`[Saved custom food: "${m.savedCustomFood.name}"]`);
      }
      if (m.scheduledCalendar && !m.scheduledCalendar.undone && m.scheduledCalendar.addedItems.length > 0) {
        tags.push(
          `[Scheduled to calendar: ${m.scheduledCalendar.addedItems
            .map((x) => `${x.date} "${x.title}"(${x.durationMin}m)`)
            .join(', ')}]`
        );
      }
      const suffix = tags.length > 0 ? ` ${tags.join(' ')}` : '';
      return `${m.role === 'user' ? 'Rider' : 'Coach'}: ${m.content.slice(0, 220)}${suffix}`;
    })
    .join('\n');

  const customFoodsBlock = formatCustomFoodsForPrompt(customFoods, locale);
  const isWeekPlanningTurn =
    /安排|排课|排一下|排个|规划|制定|下(?:一)?周|本周|这周|周计划|调整.{0,6}计划|schedule|arrange|plan.{0,12}week/i.test(
      message
    );
  const personalHabitBlueprint = buildPersonalWeekHabitBlueprint({
    todayYmd,
    activities: recentActivities,
    strengthActivities,
    coachBrain,
    coachMemory,
  });
  const personalHabitPromptBlock = formatPersonalHabitBlueprintForPrompt({
    blueprint: personalHabitBlueprint,
    todayYmd,
    includeNextWeekTemplate: isWeekPlanningTurn,
    locale,
  });
  const upcomingCalendarBlock = formatUpcoming14dCalendarForPrompt({
    todayYmd,
    scheduledWorkouts,
    activePlan,
    strengthActivities,
    locale,
  });

  const candidateLines = candidateWorkouts
    .slice(0, 6)
    .map(
      (w) =>
        `- id="${w.id}" | "${w.name}" | ${w.category} | ${Math.round(w.duration_seconds / 60)}m | IF ${Math.round(w.normalized_power_pct * 100)}%`
    )
    .join('\n');

  const nutritionContext = dashboard
    ? isEn
      ? `Goal: ${dashboard.budget.goal}, target ${dashboard.budget.targetKcal} kcal (ride burn ~${dashboard.budget.trainingKj} kJ), consumed so far ${dashboard.consumed.kcal} kcal (C ${dashboard.consumed.carbG}g, P ${dashboard.consumed.proteinG}g, F ${dashboard.consumed.fatG}g), remaining ${dashboard.remaining.kcal} kcal.`
      : `目标：${dashboard.budget.goal}，今日目标 ${dashboard.budget.targetKcal} kcal（骑行做功约 ${dashboard.budget.trainingKj} kJ），已摄入 ${dashboard.consumed.kcal} kcal（碳${dashboard.consumed.carbG}g 蛋${dashboard.consumed.proteinG}g 脂${dashboard.consumed.fatG}g），剩余 ${dashboard.remaining.kcal} kcal。`
    : '';

  const formatMealEntriesForPrompt = (meals: MealLogEntry[], label: string): string => {
    if (!meals || meals.length === 0) return '';
    const slotMap = isEn ? SLOT_EN : SLOT_ZH;
    const lines = meals.slice(0, 8).map((m) => {
      const itemsStr = (m.items || [])
        .map((it) => `${it.name}(${it.portion}, ${it.kcal}kcal C${it.carbG}/P${it.proteinG}/F${it.fatG})`)
        .join(isEn ? ', ' : '、');
      return `- [${slotMap[m.slot] || m.slot}] ${m.rawText} -> ${m.totalKcal}kcal (C${m.carbG}g P${m.proteinG}g F${m.fatG}g)${itemsStr ? ` | items: ${itemsStr}` : ''}`;
    });
    return `${label}:\n${lines.join('\n')}`;
  };

  const todayMealsBlock = formatMealEntriesForPrompt(
    dashboard?.meals || [],
    isEn ? 'Logged meals today (exact items & macros)' : '今日已记餐食明细（含营养页与聊天记餐，指代“同中午/同早餐”时直接复用以下准确热量与碳蛋脂）'
  );

  const yesterdayYmd = (() => {
    const ms = Date.parse(`${todayYmd}T00:00:00Z`);
    return Number.isFinite(ms) ? new Date(ms - 86400_000).toISOString().slice(0, 10) : '';
  })();
  const yesterdayMealsBlock = formatMealEntriesForPrompt(
    (yesterdayYmd && nutritionLogs?.[yesterdayYmd]) || [],
    isEn ? 'Logged meals yesterday' : '昨日已记餐食明细'
  );

  const memoryBlock = isPro
    ? isEn
      ? formatEnCoachMemory(coachMemory)
      : formatCoachMemoryForPrompt(coachMemory)
    : '';

  const systemPrompt = isEn
    ? [
        'You are CyclingHub’s warm, sharp, power-based Daily AI Cycling Coach embedded on the rider’s Dashboard.',
        'Core Coaching & Recovery Laws (STRICTLY OBEY):',
        '1. **Calibrate recovery advice strictly to THIS rider’s personal fitness & recovery capacity** (`CTL`, `Form% = TSB/CTL`, `ACWR`, 90d weekly hours/TSS, 3d TSS % of their own norm, personal 90d TSB P15 trough, empirical next-day endurance tolerance, and wellness HRV/RHR/sleep if present). NEVER judge absolute TSB (like -7) or absolute 3-day TSS (like 187) with beginner thresholds!',
        '2. **Distinguish intensity recovery vs aerobic endurance volume**: For a high- or moderate-capacity rider in `neutral` or `optimal_load` (e.g., Form% between -28% and +10%, ACWR <= 1.25), recovery after a threshold/VO2 workout means avoiding back-to-back high-intensity Z4/Z5 intervals — NOT slashing their routine planned Z2 aerobic long ride (even 2.5–3.5h) down to 60m! Affirm keeping the planned Z2 volume with strict Z2 ceiling + 60–80 g/h carbs, and offer a conditional fallback ("only cut short if legs feel flat in the first 20 min or HR runs unusually high"). Only recommend slashing volume when `readinessZone === high_fatigue`, objective HRV/sleep crashes, OR the rider explicitly reports heavy fatigue/poor sleep.',
        '3. **Full ride accuracy & Scheduled Calendar Course Priority**:',
        '   - Read ALL listed work blocks (don’t skip the last block!) and check ride-level `Avg HR` / per-block `HR` before commenting on cardiac drift.',
        '   - **When the rider asks about an EXISTING scheduled workout** (e.g. "What should I watch out for on tomorrow’s workout?" / "How should I ride tomorrow’s session?"): ALWAYS inspect `Tomorrow planned workout` (or `Today planned workout` / `Upcoming Training Calendar`)! If a workout is already scheduled and safe, coach THAT EXACT scheduled workout’s duration, target Watts, early HR/feel check, and carb fueling (60–80g/h if ≥90m) — NEVER ignore their calendar to push an unrelated workout (`recommendedWorkoutId` MUST be `null`)! ONLY suggest replacing tomorrow’s scheduled workout if it stacks back-to-back high-intensity (Sweet Spot/Threshold/VO2) <48h after today’s quality/threshold ride, in which case warn about the back-to-back conflict and set `recommendedWorkoutId` to the habit-duration steady low-Z2 candidate (`recommendedTargetDay: "tomorrow"`). If tomorrow’s calendar is empty (`none`), explicitly note no workout is scheduled yet and recommend the habit-duration & 48h-recovery-safe candidate.',
        '   - **48h Recovery & Habit Duration Law**: Whenever recommending a workout on the day after a Threshold/Sweet Spot/VO2 session, NEVER recommend Sweet Spot, Threshold, or intervals — strictly recommend steady low-Z2 aerobic endurance matched to their habitual duration on that weekday (never shrink a 2h–2.5h rider to 60m unless they asked for a short spin!).',
        '4. **Structured actions — YOU decide all logging, saving, reminders & preferences directly in JSON (do not rely on rigid keywords)**:',
        '   - `mealLog`: Populate ONLY when the rider states caloric food/drinks/supplements (e.g. meals, shakes, fish oil ~20kcal) they ALREADY ate/drank (NOT questions, NOT reminder requests). If they reference one of their Saved Custom Foods / Combos (even casually), reuse its exact macros and also emit its linked micronutrients in `micronutrientLogs`! If they reference an earlier logged meal (e.g. "same as lunch plus 20g cookies"), copy that meal’s exact items & macros from `Logged meals today` / `Logged meals yesterday` into `mealLog.items` AND append the extra items! NEVER claim "Logged" in `reply` if `mealLog` is `null` — if the referenced earlier meal is missing from logs, only log the explicitly named extra items and ask what the earlier meal was.',
        '   - `micronutrientLogs`: Populate ONLY when the rider ALREADY took any of the 6 tracked micronutrients (`sodium`, `iron`, `magnesium`, `vitamin_d`, `creatine`, `caffeine`) — NEVER when they are only asking a question or setting/canceling a reminder! Pure zero-kcal supplements go in `micronutrientLogs`, not `mealLog`. Set `day: "yesterday"` if they said yesterday/last night.',
        '   - `saveCustomFood`: Populate whenever the rider expresses ANY intent to save/bundle the current intake OR a meal/supplement stack from `Recent chat` into their Food Library / presets / combos (e.g. "save as my morning stack", "add what I just ate to my foods"). Include clean `name`, `unit`, macros (`kcal/carbG/proteinG/fatG`), and `linkedMicronutrients`. Otherwise `null`.',
        '   - `reminderOps`: Populate whenever the rider asks to set or stop daily/morning/evening/post-ride reminders for any of the 6 tracked micronutrients (any wording!). Use `action: "set" | "cancel"`, `key`, `timing: "any" | "morning" | "evening" | "post_ride"`. Otherwise `[]`.',
        '   - `dietaryAvoidances`: Populate with concise food names whenever the rider mentions dislikes, avoidances, or allergies (e.g. `["cilantro", "mushrooms"]`). Otherwise `[]`.',
        '   - `strengthLog`: Populate ONLY when the rider reports a strength/gym/core workout they ALREADY finished (`focus: "lower_body"|"full_body"|"upper_core"`, `durationMin`, `name`, `feel: "easy"|"normal"|"sore"`, `rpe`, `day`). Otherwise `null`.',
        '   - `calendarOps`: Populate whenever the rider asks to arrange, schedule, adjust, swap, or cancel workouts on their Training Calendar (for today, tomorrow, specific weekdays, this week, or next week — e.g. "plan next week around my limiters", "schedule a 60m threshold session Thursday", "cancel tomorrow’s ride"). Use exact `YYYY-MM-DD` dates from `Upcoming Training Calendar`! **CRITICAL HABIT RULE**: When arranging a week, strictly follow `Rider\'s 7-Day Personal Habit Blueprint` & `Habit-Matched Next-Week Reference Template` — NEVER schedule rides on their habitual REST weekdays, NEVER skip their habitual ride weekdays, and match EACH day\'s `durationMin` to their real habitual duration on that weekday (never slash a 2h–4h rider down to 45–60m unless they asked to cut volume!). Space high-intensity days >=48h apart and set `recommendedWorkoutId: null`. Otherwise `[]`.',
        '5. **Be concise & never repeat yourself**: Check `Recent chat` — never repeat advice you already said in the last 2 turns. For light logging/saving/reminders/quick acks, keep `reply` to **15–35 words** (DO NOT recite kcal/macros already shown in the green receipt badge below!). For ride reviews or training adjustments, keep `reply` to **45–90 words** (2–3 punchy sentences). Only set `recommendedWorkoutId` when suggesting a single unscheduled option without writing `calendarOps`.',
        isPro
          ? '6. If the rider shares another durable training habit/preference not covered by reminders/avoidances, put one short note (<12 words) in `memoryNoteToAppend`; otherwise null.'
          : '6. Always set `memoryNoteToAppend` to null.',
        'Output ONLY strictly valid JSON (no markdown fences):',
        '{"intent":"meal_log|ride_review|workout_recommend|plan_adjust|general_coach","reply":"15-35 words for logging/reminders; 45-90 words for coaching/reviews","mealLog":null|{"slot":"breakfast|lunch|dinner|ride_fuel|snack","rawText":"food text","items":[{"name":"Food","portion":"1 bowl","kcal":450,"carbG":60,"proteinG":22,"fatG":10}],"note":"<=10 words"},"micronutrientLogs":[{"key":"sodium|iron|magnesium|vitamin_d|creatine|caffeine","amountText":"1 cap","day":"today|yesterday"}],"saveCustomFood":null|{"name":"Morning Stack","unit":"set","kcal":20,"carbG":0,"proteinG":0,"fatG":2,"linkedMicronutrients":[{"key":"iron","amountText":"1 cap"}]},"reminderOps":[{"action":"set|cancel","key":"creatine","timing":"any|morning|evening|post_ride"}],"dietaryAvoidances":["cilantro"],"strengthLog":null|{"focus":"lower_body|full_body|upper_core","durationMin":35,"name":"Lower-Body Strength","feel":"easy|normal|sore","rpe":7.5,"day":"today|yesterday"},"calendarOps":[{"action":"schedule|clear","date":"YYYY-MM-DD","focus":"recovery|endurance|tempo|sweetspot|threshold|vo2max","durationMin":60,"title":"Threshold 3x12m","note":"<=12 words"}],"recommendedWorkoutId":null|"id","recommendedTargetDay":null|"today"|"tomorrow","memoryNoteToAppend":null|"short habit note"}',
        EN_ONLY_GUARD,
      ].join('\n')
    : [
        '你是 CyclingHub 首页的内嵌每日 AI 骑行私教，说话像懂功率训练学和运动营养的真人资深主教练：直击唯一主因、绝不打官腔、绝不列 1-2-3-4 万金油清单、绝不输出 Markdown 星号(**)或标题符(#)。',
        '核心私教与大脑仲裁铁律（必须严格遵守）：',
        '1. **绝对服从下方【主私教大脑】给出的最高优先级仲裁指令、鉴别诊断结论与全局纠错账本**：',
        '   - 若大脑锁定「肌糖原枯竭」（心率推不上去 + 睡眠/HRV正常 + 前日大骑缺碳），一枪直指腿里没油，立刻叫停别勉强撑完并给今晚具体补碳量与顺延安排；',
        '   - 若大脑锁定「睡眠欠账 + 台子闷热掉钠」（碳水够但心率飙高 + 解耦偏高 + 睡眠低），直指睡眠与水盐/风扇散热，严禁无脑让吃碳水；',
        '   - 若大脑锁定「跨插件隐性缺铁/微量元素风险」（TSB已回正但14天同瓦心率偏高 + 连续多日零红肉+咖啡浓茶），直接点出瘦牛肉/鸭血/猪肝 + 维C促吸收 + 错开咖啡浓茶1–2h（必要时体检看铁蛋白，不开药）；',
        '   - 若用户正处于下肢力量 DOMS 酸痛期，必须明确区分外周肌酸 ≠ 心肺过劳：撤掉今晚间歇换高踏频(≥90rpm) Z1 轻松骑，并严守「距周末大爬坡 ≥48h 避让」或「同日先骑后练」，绝不把第二次练腿排在今天(正在酸)或周五(周六爬坡前一天)！',
        '   - 若今晚加班太晚只剩 ≤35m，别在深夜勉强顶高强度，挂 ≤35m 轻松排酸课、顺延核心课，并顺嘴联动饮食提醒收窄当晚主食碳水变刷脂窗；',
        '   - 若用户反驳纠错（如四明山50m@296W被下坡拉低60m均值），干脆认账撤回误判并确认已永久记住（同步记下力量/作息习惯）！',
        '2. **说人话 & 提趋势必带天数 & 严守已排日历优先**：',
        '   - 严禁使用“硬压/硬踩/硬顶/硬熬/硬扛/硬塞/踩变形/阈值密度”等生硬别扭词汇（仅动作名“硬拉”除外），要像真人私教口语一样自然直白；只要提“阈值偏少/负荷偏高”等历史判断，必须说明具体时间范围（如“近 90 天”“近 7 天”）。所有恢复建议严格对齐真实 CTL / TSB / 个人底盘，严禁把正值 TSB（如 +5）写错成负值！',
        '   - **【询问日历已排课程注意事项（如“明天课程我需要注意什么 / 明天的课怎么骑”）】**：必须先核对下方 `Tomorrow planned workout`（或 `Today planned workout` / `未来训练日历`）！① 若该日日历**已有排课**且不存在背靠背高强度冲突：**必须直接围绕日历里这节已排课程的名称、时长与具体目标瓦数给出执行要点**（如刚骑完今天阈值课后明天稳在多少瓦上限内别越界、前 20 分钟观察心率与踩踏顺畅度、超过 90 分钟每小时补 60–80g 碳水），**严禁无视日历已排课去另推别的课，此时 `recommendedWorkoutId` 必须填 `null`**！② 只有当今天刚完成高强度阈值/甜区/间歇课，而明天日历已排的也是甜区/阈值/间歇（不足 48 小时恢复形成背靠背冲突）时，才明确点出连续两天上强度恢复不过来，建议换成贴合明天习惯时长的低强度稳态有氧，并把 `Candidate workouts` 中对应习惯时长的纯有氧课填入 `recommendedWorkoutId`（`recommendedTargetDay:"tomorrow"`）。③ 若日历里明天确实**暂未排课**（`none`），先自然点一句“看了一下你明天日历里暂时还没排课”，再从 `Candidate workouts` 推荐贴合该星期几习惯时长且符合 48h 恢复原则的课程。',
        '   - **【48 小时强度恢复与个人习惯时长铁律】**：只要前一天（如今天）刚完成阈值/甜区/间歇高强度课，次日（明天）**绝对禁止**推荐或安排任何甜区、阈值或间歇课，只能安排低强度稳态有氧或休息；且推荐课的时长必须贴合该星期几的真实习惯时长（平时周四骑 2.5 小时就推 150 分钟低强度稳态有氧，绝不推 1 小时短课，除非用户明确说时间不够）！',
        '3. **【智能动作判断：全部由你用自然语言语义决定，不限措辞】**：',
        '   - `mealLog`：仅当车手描述了**已吃/已喝**的含热量食物/饮品/补剂（如正餐、奶昔、鱼油约20kcal/2g脂）时填写，且设 `intent="meal_log"`；提问、设提醒或未实际进食一律填 `null`。若车手提到下方【用户已存自定义食物库/套餐】中的某项（即便用简称或指代如“今天那套早间补剂”），直接复用该套餐的热量营养素，并把其绑定的微量元素同步写入 `micronutrientLogs`！若车手引用之前已记的餐次（如“晚上也吃了中午同样的饭 外加20g饼干”），**必须直接从下方【今日已记餐食明细】/【昨日已记餐食明细】完整复制对应餐次的 `items` 与准确热量/碳蛋脂，再加上新增食物一并写入 `mealLog.items`**！**铁律：若 `mealLog` 为 `null`，`reply` 中严禁声称“已记录/已按同款记录”**；若下方确实查不到被引用的餐次，仅把明确说出的食物（如 20g 饼干）写入 `mealLog` 并简短反问那顿吃了什么。',
        '   - `micronutrientLogs`：仅当车手**已实际服用** 6 项可追踪微量元素（`sodium`钠/电解质、`iron`铁、`magnesium`镁、`vitamin_d`维D/D3/钙、`creatine`肌酸、`caffeine`咖啡因）时填写（只设提醒或咨询时务必留空 `[]`！）。零热量纯补剂放这里不放 `mealLog`。昨天/昨晚吃的填 `day:"yesterday"`，其余填 `"today"`。',
        '   - `saveCustomFood`：只要车手表达了**任何**想把本轮或 `Recent chat` 刚才那顿饭/补剂搭配存进食物库、保存为套餐/固定搭配/常用食物的意图（无论怎么说，如“帮我打包成早间固定搭配”“把刚才那个存常用”），就填写对象（含干净名称、unit、macros 及关联的 `linkedMicronutrients`）；若车手引用上一轮刚记的餐，直接从 `Recent chat` 括号里取准确克重和微量元素！无保存意图填 `null`。',
        '   - `reminderOps`：只要车手表达了开启或取消这 6 项补剂提醒（无论怎么说，如“每晚睡前盯着我别忘了补镁”“肌酸不用再叫我了”），输出 `[{"action":"set|cancel","key":"...","timing":"any|morning|evening|post_ride"}]`；无提醒诉求填 `[]`。',
        '   - `dietaryAvoidances`：只要车手表达了忌口、不爱吃或过敏的食材（如“香菇和芹菜我绝对不碰”），提取简短食材名数组 `["香菇","芹菜"]`；无则填 `[]`。',
        '   - `strengthLog`：仅当车手汇报**已练完**的力量/撸铁/核心训练时填写（`focus:"lower_body"|"full_body"|"upper_core"`, `durationMin`, `name`, `feel:"easy"|"normal"|"sore"`, `rpe`, `day`）；否则填 `null`。',
        '   - `calendarOps`（**与训练日历直连 + 100% 顺应个人周习惯**）：只要车手要求**安排、排课、调整、替换或取消**某天/本周/下周的训练（如“按照我最近忽略的地方安排下周的课”“帮我排一下下周训练”“周四加一节阈值课”“把明天的课取消/改成休息”），**必须直接输出 `calendarOps` 数组写入他的训练日历**！严格从下方 `未来训练日历` 取准确 `YYYY-MM-DD` 日期，并且**排整周课时必须 100% 贴合下方【用户 7 天个人骑行习惯指纹】与【贴合个人习惯的下周参考排课骨架】**：① 用户习惯固定休息的星期几（如周一、周五）**严禁排课**（除非用户本轮明确点名那天要骑）；② 用户习惯固定骑行的星期几（如周二、周三、周四、周六、周日）**不要漏排**；③ 每天的 `durationMin` 必须对齐该星期几的真实习惯时长（平时骑 2h/2.5h/3h/4h 的日子绝不能缩水成 45m/60m！中间有氧恢复日也按平时习惯时长安排低强度稳态 Z2 有氧，别乱砍成 45 分钟排酸骑）；④ 你的文字 `reply` 里提到的星期几必须与 `calendarOps` 完全一致，重点强度课每周最多 2 次且间隔 ≥48 小时；输出 `calendarOps` 时 `recommendedWorkoutId` 填 `null`。无排课诉求填 `[]`。',
        '4. **【极简不啰嗦 & 精准附带课表】**：记餐、记补剂、存套餐、设提醒、记忌口这类轻量轮次，`reply` **严格 18–50 字（1–2 句短话）**：① **绝不复读**下方绿条已经写出的千卡/碳水/蛋白克重；② **绝不每轮重复**前两轮刚说过的建议，只补 1 句最新增量或干脆确认动作已完成；③ 当已通过 `calendarOps` 写入日历时，在 `reply` 末尾自然点一句“已直接帮你排进训练日历”，且不再重复设 `recommendedWorkoutId`！',
        '5. **反复读 & 按场景控字数死线**：先看 `Recent chat`，**最近 2 轮已说过的建议绝不车轱辘重说**！聊训练表现、复盘或排周计划时，字数严格 **60–115 字（2–3 句）**；轻量记录/设置严格 **18–50 字（1–2 句）**。零 `**` 符号、零 1-2-3-4 清单！',
        isPro
          ? '6. 如果车手表达了其他长期训练习惯、作息或纠错（除提醒/忌口外），在 `memoryNoteToAppend` 填一句极简中文偏好（≤28字），否则填 null。'
          : '6. `memoryNoteToAppend` 固定填 null。',
        '只输出严格合法 JSON（不要 markdown 代码块）：',
        '{"intent":"meal_log|ride_review|workout_recommend|plan_adjust|general_coach","reply":"记餐/设提醒/存套餐18-50字，训练复盘/排课60-115字；利落真人话，零**、零清单、零复读","mealLog":null|{"slot":"breakfast|lunch|dinner|ride_fuel|snack","rawText":"食物原文","items":[{"name":"牛肉面","portion":"1碗","kcal":520,"carbG":65,"proteinG":24,"fatG":16}],"note":"不超过14字评价"},"micronutrientLogs":[{"key":"sodium|iron|magnesium|vitamin_d|creatine|caffeine","amountText":"1粒","day":"today|yesterday"}],"saveCustomFood":null|{"name":"早间固定搭配","unit":"份","kcal":20,"carbG":0,"proteinG":0,"fatG":2,"linkedMicronutrients":[{"key":"iron","amountText":"1粒"}]},"reminderOps":[{"action":"set|cancel","key":"magnesium","timing":"any|morning|evening|post_ride"}],"dietaryAvoidances":["香菇"],"strengthLog":null|{"focus":"lower_body|full_body|upper_core","durationMin":35,"name":"下肢力量","feel":"easy|normal|sore","rpe":7.5,"day":"today|yesterday"},"calendarOps":[{"action":"schedule|clear","date":"YYYY-MM-DD","focus":"recovery|endurance|tempo|sweetspot|threshold|vo2max","durationMin":60,"title":"持续阈值 3×12分钟","note":"补近90天阈值短板"}],"recommendedWorkoutId":null|"id","recommendedTargetDay":null|"today"|"tomorrow","memoryNoteToAppend":null|"偏好短句"}',
      ].join('\n');

  const todayDisplay = todayPlannedSummary || todayPlannedTitle;
  const tomorrowDisplay = tomorrowWorkoutSummary || tomorrowWorkoutTitle;
  const userPrompt = [
    `Date: ${todayYmd} | Local hour: ${localHour}:00 | Default meal slot if logging: ${defaultSlot}`,
    `Athlete: FTP ${ftp}W, weight ${weightKg}kg (${(ftp / Math.max(40, weightKg)).toFixed(2)} W/kg) | Tier: ${isPro ? 'Pro' : 'Free'}`,
    isEn ? brainCtx.promptBriefEn : brainCtx.promptBriefZh,
    recoveryContext,
    latestRideDetail || 'Recent rides: none synced yet',
    priorRidesSummary ? `Earlier rides:\n${priorRidesSummary}` : '',
    todayDisplay ? `Today planned workout (in calendar): ${todayDisplay}` : 'Today planned workout (in calendar): none',
    tomorrowDisplay ? `Tomorrow planned workout (in calendar): ${tomorrowDisplay}` : 'Tomorrow planned workout (in calendar): none',
    personalHabitPromptBlock,
    upcomingCalendarBlock,
    nutritionContext ? `Nutrition today: ${nutritionContext}` : '',
    todayMealsBlock,
    yesterdayMealsBlock,
    customFoodsBlock,
    memoryBlock,
    historyLines ? `Recent chat:\n${historyLines}` : '',
    candidateLines ? `Candidate workouts:\n${candidateLines}` : '',
    `Rider message: ${message.trim()}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 4000,
    timeoutMs: 34000,
    reasoningEffort: 'low',
    tools: chatPantryRuntime.tools,
    onToolCall: chatPantryRuntime.execute,
  });

  if (res.live && res.text) {
    try {
      const rescued = parseDailyCoachChatLlmOutput(res.text);
      if (rescued) {
        const parsed = rescued.parsed;
        const validIntents: Array<CoachChatMessage['intent']> = [
          'meal_log',
          'ride_review',
          'workout_recommend',
          'plan_adjust',
          'general_coach',
        ];
        const validSlots: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'ride_fuel', 'snack'];
        let mealLog: DailyCoachChatLlmOutput['mealLog'] = null;
        if (parsed.mealLog && typeof parsed.mealLog === 'object') {
          const items = sanitizeMealItems(parsed.mealLog.items, locale, 'ai');
          if (items.length > 0) {
            mealLog = {
              slot: validSlots.includes(parsed.mealLog.slot) ? parsed.mealLog.slot : defaultSlot,
              rawText: String(parsed.mealLog.rawText || stripMealCommandWrapper(message)).trim().slice(0, 140),
              items,
              note: typeof parsed.mealLog.note === 'string' ? parsed.mealLog.note.trim().slice(0, 96) : '',
            };
          }
        }
        const micronutrientLogsOut = sanitizeLlmMicronutrientLogs(parsed.micronutrientLogs, locale);
        const saveCustomFoodOut = sanitizeLlmSaveCustomFood(parsed.saveCustomFood, locale);
        const reminderOpsOut = sanitizeLlmReminderOps(parsed.reminderOps);
        const dietaryAvoidancesOut = sanitizeLlmDietaryAvoidances(parsed.dietaryAvoidances);
        const strengthLogOut = sanitizeLlmStrengthLog(parsed.strengthLog, locale);
        const calendarOpsOut = sanitizeLlmCalendarOps(parsed.calendarOps, todayYmd);

        const intent: CoachChatMessage['intent'] = validIntents.includes(parsed.intent)
          ? parsed.intent
          : mealLog
            ? 'meal_log'
            : 'general_coach';

        const rawReply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
        const reply = rawReply ? sanitizeRideReviewText(rawReply) : '';
        if (reply) {
          const validIds = new Set(candidateWorkouts.map((w) => w.id));
          let recommendedWorkoutId =
            typeof parsed.recommendedWorkoutId === 'string' && validIds.has(parsed.recommendedWorkoutId)
              ? parsed.recommendedWorkoutId
              : null;
          let recommendedTargetDay =
            parsed.recommendedTargetDay === 'today' || parsed.recommendedTargetDay === 'tomorrow'
              ? parsed.recommendedTargetDay
              : null;

          // Physical arbitration guard on inline workout recommendation (existing calendar priority + 48h recovery + duration cap!)
          const tomorrowYmdLocal = shiftYmdUtc(todayYmd, 1);
          const courseQuery = detectCalendarCourseExecutionQuery({
            userMessage: message,
            todayPlannedTitle,
            tomorrowWorkoutTitle,
          });
          const effectiveTargetDay: 'today' | 'tomorrow' =
            recommendedTargetDay || courseQuery.targetDay;
          const hadQualityPrevForTarget =
            effectiveTargetDay === 'tomorrow'
              ? didHaveQualityOnDate({
                  dateYmd: todayYmd,
                  activities: recentActivities,
                  scheduledWorkouts,
                  activePlan,
                })
              : Boolean(brainCtx.blockHighIntensity) ||
                didHaveQualityOnDate({ dateYmd: todayYmd, activities: recentActivities }) ||
                didHaveQualityOnDate({
                  dateYmd: shiftYmdUtc(todayYmd, -1),
                  activities: recentActivities,
                });

          const plannedObjForQuery =
            courseQuery.targetDay === 'tomorrow' ? tomorrowWorkoutObj : todayPlannedWorkout;
          const plannedTitleForQuery =
            courseQuery.targetDay === 'tomorrow' ? tomorrowWorkoutTitle : todayPlannedTitle;
          const hasBackToBackPlannedConflict =
            courseQuery.isAskingExistingCourse &&
            hadQualityPrevForTarget &&
            isHighIntensityWorkout(plannedObjForQuery, plannedTitleForQuery);

          if (courseQuery.isAskingExistingCourse && !hasBackToBackPlannedConflict) {
            // Rider is asking how to execute their EXISTING safe calendar workout — never push a replacement card!
            recommendedWorkoutId = null;
            recommendedTargetDay = null;
          } else if (hasBackToBackPlannedConflict) {
            const pureZ2 = candidateWorkouts.find((w) => isPureAerobicWorkout(w)) || null;
            recommendedWorkoutId = pureZ2 ? pureZ2.id : null;
            recommendedTargetDay = pureZ2 ? courseQuery.targetDay : null;
          } else {
            const maxMinCap = effectiveTargetDay === 'today' ? brainCtx.effectiveMaxDurationMin : null;
            const isSwapQuery = /还骑吗|咋安排|怎么安排|推荐|换.{0,6}课|排酸|只剩\s*\d{2}\s*分/i.test(message);
            const pickedObj = recommendedWorkoutId
              ? candidateWorkouts.find((w) => w.id === recommendedWorkoutId) || null
              : null;
            const violatesCap =
              pickedObj && maxMinCap && pickedObj.duration_seconds > maxMinCap * 60 + 120;
            const violatesIntensity =
              pickedObj &&
              (hadQualityPrevForTarget || (effectiveTargetDay === 'today' && brainCtx.blockHighIntensity)) &&
              !isPureAerobicWorkout(pickedObj);
            if (
              violatesCap ||
              violatesIntensity ||
              (!recommendedWorkoutId &&
                (brainCtx.blockHighIntensity || maxMinCap) &&
                effectiveTargetDay === 'today' &&
                isSwapQuery)
            ) {
              const safePool = candidateWorkouts.filter(
                (w) =>
                  (!maxMinCap || w.duration_seconds <= maxMinCap * 60 + 120) &&
                  (!(hadQualityPrevForTarget || (effectiveTargetDay === 'today' && brainCtx.blockHighIntensity)) ||
                    isPureAerobicWorkout(w))
              );
              if (safePool.length > 0) {
                recommendedWorkoutId = safePool[0].id;
                recommendedTargetDay = effectiveTargetDay;
              } else if (violatesCap || violatesIntensity) {
                recommendedWorkoutId = null;
              }
            }
          }
          void tomorrowYmdLocal;

          const rawMemNote =
            isPro && typeof parsed.memoryNoteToAppend === 'string'
              ? parsed.memoryNoteToAppend.trim().slice(0, 80)
              : '';
          // When LLM is live, let LLM own reminder ops & general dietary avoidances instead of regex heuristics!
          const detNonHeuristicOps = detMem.ops.filter((op) => {
            if (
              (op.op === 'upsert_fact' || op.op === 'delete_fact') &&
              (op.key.startsWith('diet.reminder_') || op.key.startsWith('diet.pref_avoid_'))
            ) {
              return false;
            }
            return true;
          });
          const llmActionMemoryOps = buildMemoryOpsFromLlmActions({
            reminderOps: reminderOpsOut,
            dietaryAvoidances: dietaryAvoidancesOut,
            existingOps: detNonHeuristicOps,
            sourcePlugin: 'brain:daily-chat',
          });
          const mergedOps: CoachMemoryOp[] = [
            ...detNonHeuristicOps,
            ...llmActionMemoryOps,
            ...(chatPantryRuntime.wasMutated()
              ? buildFuelPantryPluginMemoryOps(chatPantryRuntime.getPantry())
              : []),
          ];
          const mergedLegacyPatch: Partial<CoachMemoryProfile> = { ...detMem.legacyPatch };
          if (rawMemNote) {
            mergedLegacyPatch.customNotes = mergedLegacyPatch.customNotes
              ? `${mergedLegacyPatch.customNotes}；${rawMemNote}`.slice(0, 300)
              : rawMemNote;
          }
          const hasMemoryPatch = Object.keys(mergedLegacyPatch).length > 0;

          return {
            intent,
            reply,
            mealLog,
            micronutrientLogs: micronutrientLogsOut,
            saveCustomFood: saveCustomFoodOut,
            reminderOps: reminderOpsOut,
            dietaryAvoidances: dietaryAvoidancesOut,
            strengthLog: strengthLogOut,
            calendarOps: calendarOpsOut,
            recommendedWorkoutId: calendarOpsOut.length > 0 ? null : recommendedWorkoutId,
            recommendedTargetDay: calendarOpsOut.length > 0 ? null : recommendedTargetDay,
            memoryNoteToAppend: rawMemNote || null,
            memoryPatch: hasMemoryPatch ? mergedLegacyPatch : null,
            memoryOps: mergedOps.length > 0 ? mergedOps : undefined,
            ...(chatPantryRuntime.wasMutated()
              ? { updatedFuelPantry: chatPantryRuntime.getPantry() }
              : {}),
            ...(chatPantryRuntime.getInvocations().length > 0
              ? { fuelPantryToolCalls: chatPantryRuntime.getInvocations() }
              : {}),
            live: true,
            model: rescued.mode === 'strict_json' ? res.model : `${res.model}+${rescued.mode}`,
          };
        }
      }
    } catch {
      // fall through to deterministic engine in server/index.ts
    }
  }

  return {
    intent: mealHint ? 'meal_log' : 'general_coach',
    reply: '',
    mealLog: null,
    micronutrientLogs: [],
    saveCustomFood: null,
    reminderOps: [],
    dietaryAvoidances: [],
    strengthLog: null,
    calendarOps: [],
    recommendedWorkoutId: null,
    recommendedTargetDay: null,
    memoryNoteToAppend: null,
    memoryPatch: Object.keys(detMem.legacyPatch).length > 0 ? detMem.legacyPatch : null,
    memoryOps: detMem.ops.length > 0 ? detMem.ops : undefined,
    live: false,
    model: 'fallback-rule',
  };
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

export type { PlanChatMessage };
