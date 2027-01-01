/**
 * StepFun LLM & Coach Plugins Facade (`server/services/stepfunClient.ts`).
 *
 * Modular architecture:
 * - `server/services/stepfunGateway.ts`: pure HTTP Chat/Tool-Call & StepFun ASR transport gateway.
 * - `server/coach/brain/contextCompiler.ts`: unified `compileCoachContext` global memory compiler.
 * - `server/coach/plugins/dailyCoachChatPlugin.ts`: daily coach chat & structured calendar/meal/micro actions.
 * - `server/coach/plugins/nutritionLlmPlugin.ts`: 1-sentence meal parser & nutrition advisor.
 * - `server/coach/plugins/rideReviewAndBriefPlugin.ts`: single-ride review, hexagon advice, race brief & Strava 1-liner.
 * - `server/coach/plugins/todayDecisionPlugin.ts`: on-demand daily readiness workout decision.
 * - `server/coach/plugins/racePlanIntakePlugin.ts`: conversational block/race plan intake.
 * - `server/coach/plugins/racePlanRevisePlugin.ts`: natural-language plan revision & custom workout composer.
 */
export {
  callStepFunChat,
  formatCoachMemoryForPrompt,
  resolveSafeAudioFormat,
  transcribeStepFunAudio,
  type StepFunAsrResult,
} from './stepfunGateway.ts';
export { compileCoachContext } from '../coach/brain/contextCompiler.ts';
export {
  fallbackParseEnglishMeal,
  generateNutritionAiAdvice,
  parseAndStripNutritionMemoryTrailer,
  parseMealWithAi,
  type ParseMealAiResult,
} from '../coach/plugins/nutritionLlmPlugin.ts';
export {
  CURRENT_AI_REVIEW_VERSION,
  generateHexagonCoachAdvice,
  generateRaceCoachBrief,
  generateRiduckOneLiner,
  generateSingleRideAiReview,
  sanitizeRideReviewText,
} from '../coach/plugins/rideReviewAndBriefPlugin.ts';
export { chatForRacePlanIntake } from '../coach/plugins/racePlanIntakePlugin.ts';
export { generateTodayCoachDecision } from '../coach/plugins/todayDecisionPlugin.ts';
export {
  composeCustomWorkoutsForPlan,
  reviseTrainingPlanWithAi,
} from '../coach/plugins/racePlanRevisePlugin.ts';
export {
  buildDeterministicRideSummaryOneLiner,
  buildPublicHealthPayload,
  DETERMINISTIC_NUTRITION_MODEL,
  DETERMINISTIC_POWER_MODEL,
  filterLlmEligibleActivities,
  hasAnyStravaActivity,
  hasOnlyStravaActivities,
  isStravaDerivedActivity,
  sanitizeCoachBrainForLlm,
  sanitizeDashboardForLlm,
} from './stravaCompliance.ts';
export {
  buildDeterministicFtpPromptBlock,
  generateDailyCoachChatReply,
  guardCoachFtpMathInReply,
  normalizeEscapedNewlines,
  parseDailyCoachChatLlmOutput,
  type DailyCoachChatLlmOutput,
  type ParsedDailyCoachChatResult,
} from '../coach/plugins/dailyCoachChatPlugin.ts';
export type { PlanChatMessage } from '../../src/types.ts';
