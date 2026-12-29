/**
 * Deterministic verification suite for CyclingHub training science engines.
 * Run with: npx tsx server/engines/__tests__/verifyEngines.ts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bestContinuousWindow, computeCpCurve } from '../cpWindows.ts';
import { analyzeOutdoorWorkBlocks } from '../outdoorBlocks.ts';
import {
  buildIcuWorkoutPayload,
  parseIcuCalendarEventToWorkout,
  verifyIcuWorkoutReadback,
} from '../icuWorkoutDoc.ts';
import {
  buildRaceCarbLoadPlan,
  calculateDailyNutrition,
  calculateGoalAwareDailyBudget,
  fallbackParseChineseMeal,
  matchCustomFoodsFromMealText,
  suggestGapFillMeals,
} from '../nutrition.ts';
import { buildHexagonReport, isPlausibleBenchmarkSample, type BenchmarkSample } from '../hexagonBenchmark.ts';
import {
  DEFAULT_CUSTOM_WRITEBACK_TEMPLATE,
  MARKER_END,
  MARKER_START,
  extractUserHandwrittenNote,
  mergeStravaDescription,
  renderRiduckBlock,
} from '../stravaWriteback.ts';
import {
  applyPlanRevisionOps,
  applySingleDayQuickAction,
  buildGpxRouteSimulationWorkout,
  generateRacePlan,
  healWorkoutObject,
  recommendGpxSpecialtyWorkouts,
  sanitizeAiCustomWorkout,
} from '../racePlanEngine.ts';
import { expandBlocks } from '../../../src/types.ts';
import { analyzeGpxRoute } from '../../../src/utils/gpxAnalyzer.ts';
import { buildLast30DaysAudit, formatAudit30dForPrompt } from '../trainingAudit.ts';
import { estimateCurrentFtp } from '../ftpEstimator.ts';
import { buildProgressCompareReport } from '../progressCompare.ts';
import {
  MEMBERSHIP_SKUS,
  REDEEM_CODE_ALPHABET,
  checkRedeemRateLimit,
  computeStackedMembership,
  consumeRedeemCode,
  generateOneTimeCodes,
  importRedeemCodes,
  loadRedeemCodesDb,
  recordRedeemFailure,
  resetRedeemRateLimiter,
  resetRedeemStoreCache,
  resolveDomesticPayPolicy,
  saveRedeemCodesDb,
} from '../../services/redeemStore.ts';
import { parseFitActivityBuffer, formatLocalYmd } from '../../services/fitParser.ts';
import {
  buildCheatCardSummary,
  buildErgText,
  buildFitWorkoutBytes,
  buildMrcText,
  inspectFitWorkoutPlan,
} from '../../../src/services/workoutExport.ts';
import { extractFitFilesFromZip } from '../../../src/utils/zipExtract.ts';
import { analyzeGpxRoute } from '../../../src/utils/gpxAnalyzer.ts';
import { resolveDashboardWorkoutSlot } from '../../../src/utils/personalizedWorkoutPicker.ts';
import { buildCalendarRangePayload } from '../calendarEngine.ts';
import FitParserModule from 'fit-file-parser';
import zlib from 'node:zlib';
import { classifyErrorCategory } from '../../services/analytics.ts';
import { classifyClientError } from '../../../src/services/analytics.ts';
import {
  addScheduledWorkout,
  createSessionForUser,
  createUserAccount,
  deleteScheduledWorkout,
  findOrCreateOAuthUser,
  getSafeClientState,
  getUserState,
  loadMultiUserDb,
  resetMultiUserDbCache,
  resolveAndMergeProviderAccount,
  resolveSessionUser,
  sanitizeActivityRecord,
  saveConnectionTokens,
  saveUserState,
  updateScheduledWorkout,
  upsertImportedIcuScheduledWorkouts,
  upsertRealActivities,
} from '../../services/store.ts';
import { sanitizeClientActivities, sanitizeClientAppState } from '../../../src/services/offlineCache.ts';
import type { ActivityRecord, AthleteProfile, Workout } from '../../../src/types.ts';

const repeatFixtureWorkout: Workout = {
  id: 'fixture-climb-threshold',
  name: '爬坡阈值 3×15m',
  description: '3×15 分钟阈值间歇测试样例',
  category: 'threshold',
  source: 'test',
  sportType: 'bike',
  tags: ['threshold', 'sweetspot'],
  author: 'test',
  duration_seconds: 5760,
  normalized_power_pct: 0.80,
  blocks: [
    { type: 'Warmup', duration: 900, powerLow: 0.50, powerHigh: 0.70 },
    { type: 'SteadyState', duration: 600, power: 0.90, cadence: 85, groupId: 'thr-grp', repeat: 3 },
    { type: 'SteadyState', duration: 300, power: 0.95, cadence: 75, groupId: 'thr-grp', repeat: 3 },
    { type: 'SteadyState', duration: 420, power: 0.55, groupId: 'thr-grp', repeat: 3 },
    { type: 'Cooldown', duration: 900, powerLow: 0.70, powerHigh: 0.50 },
  ],
  raw_zwo_file: '',
};

// 1. Cross-check cpWindows.ts against Python cp_windows.py on synthetic 1Hz ride
const streamLen = 2400; // 40 min
const time = Array.from({ length: streamLen }, (_, i) => i);
const watts = time.map((t) => {
  if (t >= 300 && t < 315) return 520; // 15s sprint
  if (t >= 600 && t < 900) return 260; // 5m VO2 climb
  if (t >= 1100 && t < 2300) return 215; // 20m threshold
  return 145;
});
const altitude = time.map((t) => (t >= 600 && t < 900 ? 100 + (t - 600) * 0.25 : 100));
const heartrate = time.map((t) => (t >= 600 && t < 900 ? 174 : t >= 1100 && t < 2300 ? 164 : 138));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chub-test-'));
const cpInputPath = path.join(tmpDir, 'cp_in.json');
fs.writeFileSync(cpInputPath, JSON.stringify([{ id: 'r1', date: '2026-12-20', name: 'Test Ride', time, watts }]));

const pyCpRaw = execFileSync('python3', [
  '/Users/danni/.codex/skills/cycling-coach-icu/scripts/cp_windows.py',
  cpInputPath,
  '--durations',
  '15,60,300,1200,3600',
], { encoding: 'utf-8' });
const pyCp = JSON.parse(pyCpRaw).best_windows;
const tsCp = computeCpCurve([{ id: 'r1', date: '2026-12-20', name: 'Test Ride', time, watts }], [15, 60, 300, 1200, 3600]);

for (const d of ['15', '60', '300', '1200']) {
  assert.ok(pyCp[d] && tsCp[d], `Duration ${d}s should be found`);
  const diff = Math.abs(pyCp[d].watts - tsCp[d]!.watts);
  assert.ok(diff < 0.2, `CP${d} mismatch: py=${pyCp[d].watts}, ts=${tsCp[d]!.watts}`);
}
// 40-min ride MUST NOT produce CP60 (3600s)
assert.equal(pyCp['3600'], null);
assert.equal(tsCp['3600'], null);

// Gap test: 10s pause breaks strict stitching across pause
const gappedTime = [...Array.from({ length: 100 }, (_, i) => i), ...Array.from({ length: 100 }, (_, i) => 115 + i)];
const gappedWatts = gappedTime.map(() => 300);
assert.equal(bestContinuousWindow(gappedTime, gappedWatts, 150), null, 'Must never stitch across 15s pause');
assert.ok(bestContinuousWindow(gappedTime, gappedWatts, 60)?.watts === 300, 'Contiguous 60s inside segment valid');

// 2. Cross-check outdoorBlocks.ts against Python outdoor_blocks.py
const obInputPath = path.join(tmpDir, 'ob_in.json');
fs.writeFileSync(obInputPath, JSON.stringify({ time, watts, altitude, heartrate }));
const pyObRaw = execFileSync('python3', [
  '/Users/danni/.codex/skills/cycling-coach-icu/scripts/outdoor_blocks.py',
  obInputPath,
  '--ftp',
  '205',
], { encoding: 'utf-8' });
const pyOb = JSON.parse(pyObRaw);
const tsOb = analyzeOutdoorWorkBlocks({ time, watts, altitude, heartrate }, { ftp: 205 });

assert.equal(tsOb.workBlocks.length, pyOb.detected_work_blocks.length, 'Outdoor block count should match Python');
assert.equal(tsOb.countsAsQuality, true, 'Ride with 5m@260W + 20m@215W must count as quality');
for (let i = 0; i < tsOb.workBlocks.length; i++) {
  const diffW = Math.abs(tsOb.workBlocks[i].avgWatts - pyOb.detected_work_blocks[i].avg_watts);
  assert.ok(diffW < 1.5, `Block ${i} avgWatts mismatch: ts=${tsOb.workBlocks[i].avgWatts} vs py=${pyOb.detected_work_blocks[i].avg_watts}`);
}

// 3. Native ICU workout_doc %ftp + nested reps + readback verification
const icuPayload = buildIcuWorkoutPayload(repeatFixtureWorkout, '2026-12-28');
assert.equal(icuPayload.category, 'WORKOUT');
// Actual summed block duration: 900 + 3*(600+300+420) + 900 = 5760s
assert.equal(icuPayload.moving_time, 5760);
const hasNestedReps = icuPayload.workout_doc.steps.some((s) => s.reps === 3);
assert.ok(hasNestedReps, 'Workout should preserve reps=3 natively');
assert.ok(icuPayload.description.includes('Warmup\n- 15m ramp 50%-70% ftp'), 'ICU DSL must emit Warmup ramp block');
assert.ok(icuPayload.description.includes('3x\n- 10m 90% ftp 85rpm\n- 5m 95% ftp 75rpm\n- 7m 55% ftp'), 'ICU DSL must emit 3x nested repeat block');
assert.ok(icuPayload.description.includes('Cooldown\n- 15m ramp 70%-50% ftp'), 'ICU DSL must emit Cooldown ramp block');
const verifyRes = verifyIcuWorkoutReadback([icuPayload], icuPayload.name, icuPayload.moving_time);
assert.equal(verifyRes.ok, true);
assert.equal(verifyRes.allStepsUsePctFtp, true);
assert.equal(verifyRes.zoneTimesPopulated, false); // honest: not populated until ICU parses

// 4. Nutrition >=3h long-ride rule (exact worked example from nutrition-planning.md: 50kg, 3.5h @ 156W => ~3650-3750 kcal)
const nutLong = calculateDailyNutrition({
  date: '2026-12-28',
  weightKg: 50,
  gender: 'F',
  movingSec: 12600,
  avgWatts: 156,
  workSourceLabel: '计划 156W × 3小时30分',
});
assert.equal(nutLong.dayType, 'long');
assert.equal(nutLong.longRideRuleApplied, true);
assert.ok(nutLong.totalLowKcal >= 3600 && nutLong.totalHighKcal <= 3800, `Expected ~3650-3750, got ${nutLong.totalLowKcal}-${nutLong.totalHighKcal}`);
assert.ok(nutLong.icuNoteTitle.startsWith('营养｜'));

// 4b. Goal-aware fat-loss vs maintain budget & Chinese meal fallback parser
const fatLossRest = calculateGoalAwareDailyBudget({
  date: '2026-12-28',
  weightKg: 50,
  gender: 'F',
  goal: 'fat_loss',
  dayActivities: [],
});
assert.equal(fatLossRest.deltaKcal, -350, 'Fat loss rest day should apply -350 kcal deficit');
assert.ok(fatLossRest.proteinLowG >= 95, 'Fat loss should protect protein >= 1.9 g/kg');
assert.ok(fatLossRest.targetKcal >= 1450, 'Fat loss must respect physiological floor');
const parsedMeal = fallbackParseChineseMeal('2个水煮蛋、1碗米饭、2条能量胶');
assert.equal(parsedMeal.length, 3);
assert.ok(parsedMeal.reduce((s, x) => s + x.kcal, 0) >= 500);

// 4c. Custom food library priority matching (custom values MUST override built-in defaults)
const customMatch = matchCustomFoodsFromMealText('2条迈胜能量胶、150g鸡胸肉、半碗米饭、1杯冰美式', [
  { id: 'f1', name: '能量胶', unit: '条', kcal: 100, carbG: 25, proteinG: 0, fatG: 0, updatedAt: '' },
  { id: 'f2', name: '迈胜能量胶', unit: '条', kcal: 120, carbG: 30, proteinG: 0, fatG: 0, updatedAt: '' },
  { id: 'f3', name: '鸡胸肉', unit: '100g', kcal: 130, carbG: 0, proteinG: 24, fatG: 3, updatedAt: '' },
  { id: 'f4', name: '米饭', unit: '碗', kcal: 260, carbG: 56, proteinG: 5, fatG: 0.5, updatedAt: '' },
]);
assert.equal(customMatch.matchedItems.length, 3, 'Should match 3 custom foods');
assert.equal(customMatch.matchedItems[0].name, '迈胜能量胶', 'Longer custom name should win');
assert.equal(customMatch.matchedItems[0].kcal, 240, '2 x 120 kcal from custom table');
assert.equal(customMatch.matchedItems[1].kcal, 195, '150g / 100g x 130 kcal = 195');
assert.equal(customMatch.matchedItems[2].kcal, 130, '0.5 x 260 kcal = 130');
assert.deepEqual(customMatch.unmatchedClauses, ['1杯冰美式']);

// 5. Strava Compliance Wall in Hexagon Benchmark
const stravaSample: BenchmarkSample = {
  userId: 'bad',
  gender: 'M',
  weightKg: 70,
  ageGroup: '30-39',
  province: '浙江',
  isStravaDerived: true as any,
  metrics: { sprint: 14, anaerobic: 8.0, vo2max: 4.5, threshold: 3.8, durability: 3.5, climbing: 4.0 },
};
assert.equal(isPlausibleBenchmarkSample(stravaSample), false, 'Strava-derived sample MUST be blocked from benchmark pool');
assert.equal(
  isPlausibleBenchmarkSample({
    ...stravaSample,
    isStravaDerived: false,
    metrics: { ...stravaSample.metrics, durability: 82 },
  }),
  false,
  'Legacy 0-100 scale durability samples must be rejected from empirical pool'
);

const profile: AthleteProfile = {
  id: 'u1',
  nickname: '测试车手',
  gender: 'F',
  ageGroup: '30-39',
  weightKg: 52,
  province: '浙江',
  ftp: 205,
  membership: 'pro',
};
const sampleActivity: ActivityRecord = {
  id: 'act1',
  name: '周末长坡爬坡拉练',
  date: '2026-12-26',
  sportType: 'Ride',
  originProvider: 'icu_garmin',
  isStravaDerived: false,
  movingSec: 7200,
  distanceKm: 52,
  elevationM: 1180,
  avgWatts: 168,
  npWatts: 192,
  intensityFactor: 0.94,
  tss: 175,
  workKj: 1210,
  decouplingPct: 3.4,
  cpWindows: tsCp,
  workBlocks: tsOb.workBlocks,
  stimulusClass: tsOb.stimulusClass,
  countsAsQuality: tsOb.countsAsQuality,
};
const hex = buildHexagonReport({
  profile,
  activities: [sampleActivity],
  cohort: { gender: 'F', weightBand: '<55', ageGroup: 'ALL', province: '全国' },
  empiricalPool: [],
  isPro: true,
});
assert.equal(hex.dimensions.length, 6);
assert.equal(hex.benchmarkMeta.priorWeightPct, 100);

// 6. Riduck Strava Writeback idempotency & non-overwrite guarantee
const settings = {
  enabled: true,
  template: 'detailed' as const,
  position: 'append' as const,
  onlyCycling: true,
  includeSignature: true,
  includeShareLink: true,
};
const { blockText, payloadHash } = renderRiduckBlock(sampleActivity, settings, { aiOneLiner: '爬坡输出扎实，明日轻松 Z1 排酸。' });
const m1 = mergeStravaDescription({
  existingDescription: '今天和车友一起拉长坡，风景超绝！',
  blockText,
  payloadHash,
  position: 'append',
});
assert.equal(m1.changed, true);
assert.ok(m1.mergedDescription.includes('今天和车友一起拉长坡，风景超绝！'));
assert.ok(m1.mergedDescription.includes(MARKER_START));

// Re-running with same hash MUST skip (no webhook loop!)
const m2 = mergeStravaDescription({
  existingDescription: m1.mergedDescription,
  blockText,
  payloadHash,
  position: 'append',
  previouslyWrittenHash: m1.payloadHash,
});
assert.equal(m2.changed, false);
assert.equal(m2.skippedReason, 'idempotent_same_hash');

// User manually deleting CyclingHub block MUST be respected (opt-out)
const m3 = mergeStravaDescription({
  existingDescription: '我只要自己的日记',
  blockText,
  payloadHash,
  position: 'append',
  previouslyWrittenHash: m1.payloadHash,
});
assert.equal(m3.changed, false);
assert.equal(m3.skippedReason, 'user_removed_block');

// 7. Periodized Race Plan + Dynamic Re-plan alert
const plan = generateRacePlan({
  input: {
    raceName: '春季长爬坡赛',
    raceDate: '2027-02-28',
    raceType: 'climb',
    distanceKm: 35,
    elevationM: 1150,
    weeklyHours: 10,
    availableDays: [2, 4, 6, 7],
    strengthDays: [3],
    weekendHardRide: true,
    weightKg: 52,
    ftp: 205,
    startDate: '2026-12-28',
  },
  catalog: [repeatFixtureWorkout],
  recentActivities: [sampleActivity],
  gender: 'F',
});
assert.ok(plan.totalWeeks >= 8);
assert.ok(plan.phases.some((p) => p.phase === 'Taper'));
assert.ok(plan.dynamicAdjustmentAlert !== null, 'Recent hard outdoor ride should trigger dynamic re-plan suggestion');
assert.ok(plan.days.some((d) => d.nutrition.longRideRuleApplied), '10h/wk plan should include >=3h long ride triggering formula rule');

// 7b. 30-day training audit summary for AI Coach intake
const audit30d = buildLast30DaysAudit([sampleActivity], 205, 52, Date.UTC(2026, 11, 28, 12, 0, 0));
assert.equal(audit30d.totalRides, 1);
assert.equal(audit30d.qualityCount, 1);
assert.equal(audit30d.longestRideMin, 120);
assert.equal(audit30d.weeklyBuckets.length, 4);
assert.ok(formatAudit30dForPrompt(audit30d).includes('周末长坡爬坡拉练'));

// 8. Continuous-window eFTP estimation (CP20 + 2-param CP model + zero hallucination on empty rides)
const ftpEst = estimateCurrentFtp({
  activities: [sampleActivity],
  currentFtp: 195,
  weightKg: 52,
  lookbackDays: 42,
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
assert.ok(ftpEst.estimatedFtp !== null && ftpEst.estimatedFtp >= 200 && ftpEst.estimatedFtp <= 212, `Expected eFTP ~204W, got ${ftpEst.estimatedFtp}`);
assert.equal(ftpEst.suggestedAction, 'upgrade');
assert.ok(ftpEst.candidates.some((c) => c.id === 'cp20'), 'Should include CP20 evidence');
assert.ok(ftpEst.candidates.some((c) => c.id === 'cp_model'), 'Should fit 2-parameter CP model with 5m + 20m');
assert.ok(ftpEst.wPrimeKj !== null && ftpEst.wPrimeKj >= 5 && ftpEst.wPrimeKj <= 30, `Expected plausible W', got ${ftpEst.wPrimeKj}`);

const ftpEmpty = estimateCurrentFtp({
  activities: [],
  currentFtp: 205,
  weightKg: 52,
  lookbackDays: 42,
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
assert.equal(ftpEmpty.estimatedFtp, null, 'Must never hallucinate FTP with zero rides');
assert.equal(ftpEmpty.confidence, 'insufficient');

// 9. Symmetric Multi-Period CP & Aerobic Efficiency progress comparison (1m vs prev1m, 3m vs prev3m, 3m vs 6m ago)
const olderActivity: ActivityRecord = {
  ...sampleActivity,
  id: 'act_old',
  name: '上月有氧爬坡',
  date: '2026-11-15',
  avgHr: 158,
  decouplingPct: 5.2,
  cpWindows: {
    '300': { durationSec: 300, watts: 242, startSec: 0, endSec: 300, activityId: 'act_old', activityDate: '2026-11-15', activityName: '上月有氧爬坡' },
    '1200': { durationSec: 1200, watts: 200, startSec: 0, endSec: 1200, activityId: 'act_old', activityDate: '2026-11-15', activityName: '上月有氧爬坡' },
  },
};
const halfYearAgoActivity: ActivityRecord = {
  ...olderActivity,
  id: 'act_6m',
  name: '半年前基础爬坡',
  date: '2026-05-20',
  avgHr: 162,
  decouplingPct: 6.1,
  cpWindows: {
    '300': { durationSec: 300, watts: 230, startSec: 0, endSec: 300, activityId: 'act_6m', activityDate: '2026-05-20', activityName: '半年前基础爬坡' },
    '1200': { durationSec: 1200, watts: 190, startSec: 0, endSec: 1200, activityId: 'act_6m', activityDate: '2026-05-20', activityName: '半年前基础爬坡' },
  },
};
const newerActivity: ActivityRecord = {
  ...sampleActivity,
  avgHr: 150,
  decouplingPct: 2.9,
};
const progress = buildProgressCompareReport({
  activities: [newerActivity, olderActivity, halfYearAgoActivity],
  currentFtp: 205,
  weightKg: 52,
  preset: '1m_vs_prev1m',
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
const row20 = progress.cpRows.find((r) => r.key === '1200');
assert.ok(row20 && row20.deltaWatts !== null && row20.deltaWatts >= 10, `Expected 20m gain >=10W, got ${row20?.deltaWatts}`);
assert.ok(progress.efDeltaPct !== null && progress.efDeltaPct > 0, 'Lower HR at same NP should show positive EF gain');
assert.ok(progress.highlights.length >= 2);

const progress6m = buildProgressCompareReport({
  activities: [newerActivity, olderActivity, halfYearAgoActivity],
  currentFtp: 205,
  weightKg: 52,
  preset: '3m_vs_6m_ago',
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
const row20_6m = progress6m.cpRows.find((r) => r.key === '1200');
assert.ok(row20_6m && row20_6m.deltaWatts !== null && row20_6m.deltaWatts >= 20, `Expected 6m-ago 20m gain >=20W, got ${row20_6m?.deltaWatts}`);

// 9b. Sparse/unstreamed baseline MUST NEVER fabricate fake +84W eFTP or 25.8% decoupling jumps
const sparseOldRide: ActivityRecord = {
  ...olderActivity,
  id: 'act_sparse_old',
  date: '2026-09-29',
  npWatts: 126,
  decouplingPct: 25.8,
  cpWindows: {},
};
const sparseProgress = buildProgressCompareReport({
  activities: [newerActivity, sparseOldRide],
  currentFtp: 210,
  weightKg: 50,
  preset: '3m_vs_prev3m',
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
assert.equal(sparseProgress.baselineInsufficient, true, 'Unstreamed sparse baseline must be flagged insufficient');
assert.equal(sparseProgress.baselineEFtp, null, 'Must never fabricate baseline eFTP without 1Hz streams');
assert.equal(sparseProgress.eFtpDeltaWatts, null, 'Must never show bogus +84W jump on insufficient baseline');
assert.equal(sparseProgress.baselineAvgDecoupling, null, 'Must reject 25.8% sensor-glitch decoupling');

// 10. Nutrition Gap-Filler (custom-food-first) & Race 3-Day Carb Load Plan
const gapPlan = suggestGapFillMeals({
  remaining: { kcal: 720, carbG: 105, proteinG: 36, fatG: 12 },
  customFoods: [
    { id: 'cf1', name: '熟米饭', unit: '100g', kcal: 116, carbG: 26, proteinG: 2.6, fatG: 0.3, updatedAt: '' },
    { id: 'cf2', name: '鸡胸肉', unit: '100g', kcal: 130, carbG: 0, proteinG: 24, fatG: 3, updatedAt: '' },
  ],
  goal: 'maintain',
});
assert.ok(gapPlan.options.length >= 2, 'Should produce custom-priority and standard options');
assert.ok(gapPlan.options[0].items.some((x) => x.fromCustom), 'Option A should prioritize custom food library');
const raceCarb = buildRaceCarbLoadPlan({ weightKg: 50, raceDurationMin: 95, gelCarbEachG: 35 });
assert.equal(raceCarb.days.length, 4);
assert.ok(raceCarb.gelPlan.recommendedGels >= 2);

// 11. 9-Archetype Diversity Test (ensure Sprinter, Puncheur, TT, Rouleur, Climber, Randonneur, All-Rounder DO NOT collapse into Climber!)
const mkAct = (opts: {
  id: string;
  distKm: number;
  elevM: number;
  movingSec: number;
  avgWatts?: number;
  npWatts?: number;
  workKj?: number;
  decoupling?: number | null;
  cp: Record<string, number>;
  climbBlocks?: number;
}): ActivityRecord => {
  const avgW = opts.avgWatts ?? 200;
  const npW = opts.npWatts ?? Math.round(avgW * 1.06);
  const kj = opts.workKj ?? Math.round((avgW * opts.movingSec) / 1000);
  return {
    id: opts.id,
    name: opts.id,
    date: '2026-11-20',
    sportType: 'Ride',
    originProvider: 'icu_garmin',
    isStravaDerived: false,
    movingSec: opts.movingSec,
    distanceKm: opts.distKm,
    elevationM: opts.elevM,
    avgWatts: avgW,
    npWatts: npW,
    intensityFactor: 0.85,
    tss: 120,
    workKj: kj,
    decouplingPct: opts.decoupling ?? 4.5,
    cpWindows: Object.fromEntries(
      Object.entries(opts.cp).map(([k, watts]) => [
        k,
        { durationSec: Number(k), watts, startSec: 0, endSec: Number(k), activityId: opts.id, activityDate: '2026-11-20', activityName: opts.id },
      ])
    ),
    workBlocks: Array.from({ length: opts.climbBlocks || 0 }, () => ({
      startSec: 0,
      endSec: 600,
      durationSec: 600,
      avgWatts: 240,
      pctFtp: 105,
      kind: '爬坡阈值',
      score: 80,
      placement: 'mid' as const,
    })),
    stimulusClass: 'tempo_threshold',
    countsAsQuality: true,
  };
};

const baseCohort = { gender: 'M' as const, weightBand: 'ALL' as const, ageGroup: 'ALL' as const, province: '全国' };
const mkProfile = (weightKg: number, ftp: number, gender: 'M' | 'F' = 'M'): AthleteProfile => ({
  id: 'u_arch',
  nickname: '测试',
  gender,
  ageGroup: '30-39',
  weightKg,
  province: '全国',
  ftp,
  membership: 'pro',
});

const sprinterRep = buildHexagonReport({
  profile: mkProfile(76, 250),
  activities: [mkAct({ id: 's1', distKm: 60, elevM: 120, movingSec: 5400, cp: { '5': 1320, '15': 1140, '30': 680, '60': 510, '300': 305, '1200': 260 } })],
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.equal(sprinterRep.riderTypeEn, 'Sprinter', `Expected Sprinter, got ${sprinterRep.riderTypeEn}`);

const puncheurRep = buildHexagonReport({
  profile: mkProfile(68, 235),
  activities: [mkAct({ id: 'p1', distKm: 65, elevM: 420, movingSec: 5400, cp: { '5': 920, '15': 780, '30': 700, '60': 590, '300': 365, '1200': 248 } })],
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.equal(puncheurRep.riderTypeEn, 'Puncheur', `Expected Puncheur, got ${puncheurRep.riderTypeEn}`);

const ttRep = buildHexagonReport({
  profile: mkProfile(74, 305),
  activities: [
    mkAct({ id: 't1', distKm: 90, elevM: 180, movingSec: 7200, avgWatts: 225, npWatts: 238, decoupling: 6.5, cp: { '5': 940, '15': 810, '30': 550, '60': 460, '300': 330, '1200': 320, '3600': 250 } }),
    mkAct({ id: 't2', distKm: 80, elevM: 150, movingSec: 6000, avgWatts: 220, npWatts: 230, decoupling: 6.2, cp: { '1200': 315 } }),
    mkAct({ id: 't3', distKm: 70, elevM: 120, movingSec: 5400, avgWatts: 215, npWatts: 225, decoupling: 6.0, cp: { '1200': 310 } }),
  ],
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.ok(ttRep.riderTypeEn === 'TT Specialist' || ttRep.riderTypeEn === 'Rouleur / Diesel', `Expected TT/Rouleur, got ${ttRep.riderTypeEn}`);

const climberRep = buildHexagonReport({
  profile: mkProfile(56, 250),
  activities: [
    mkAct({ id: 'c1', distKm: 75, elevM: 1600, movingSec: 9000, avgWatts: 185, npWatts: 200, decoupling: 4.5, cp: { '5': 680, '15': 580, '30': 420, '60': 360, '300': 315, '1200': 265, '3600': 225 }, climbBlocks: 3 }),
    mkAct({ id: 'c2', distKm: 70, elevM: 1400, movingSec: 8400, avgWatts: 180, npWatts: 196, decoupling: 4.8, cp: { '300': 305, '1200': 260 }, climbBlocks: 3 }),
    mkAct({ id: 'c3', distKm: 65, elevM: 1300, movingSec: 7800, avgWatts: 175, npWatts: 192, decoupling: 4.9, cp: { '300': 298, '1200': 255 }, climbBlocks: 2 }),
  ],
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.ok(climberRep.riderTypeEn === 'Pure Climber' || climberRep.riderTypeEn === 'GC Contender', `Expected Pure Climber/GC, got ${climberRep.riderTypeEn}`);

const randonneurRep = buildHexagonReport({
  profile: mkProfile(70, 215),
  activities: Array.from({ length: 24 }, (_, i) =>
    mkAct({
      id: `r${i}`,
      distKm: 130,
      elevM: 450,
      movingSec: 14400,
      avgWatts: 192,
      npWatts: 205,
      workKj: 2800,
      decoupling: 1.8,
      cp: { '5': 820, '15': 710, '30': 490, '60': 420, '300': 265, '1200': 225, '3600': 214 },
    })
  ),
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.equal(randonneurRep.riderTypeEn, 'Endurance Randonneur', `Expected Endurance Randonneur, got ${randonneurRep.riderTypeEn}`);

const allRounderRep = buildHexagonReport({
  profile: mkProfile(68, 241),
  activities: Array.from({ length: 24 }, (_, i) =>
    mkAct({
      id: `a${i}`,
      distKm: 80,
      elevM: 520,
      movingSec: 7800,
      avgWatts: 185,
      npWatts: 198,
      workKj: 2200,
      decoupling: 4.8,
      cp: { '5': 840, '15': 730, '30': 515, '60': 435, '300': 296, '1200': 254, '3600': 218 },
    })
  ),
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.equal(allRounderRep.riderTypeEn, 'All-Rounder', `Expected All-Rounder, got ${allRounderRep.riderTypeEn}`);

// 12. V2 Durability & OpenData BSA Sprint Realism Checks (zero manual-FTP bias + accurate female GC endurance vs moderate sprint)
const femaleEnduranceRides = Array.from({ length: 65 }, (_, i) =>
  mkAct({
    id: `f${i}`,
    distKm: 95,
    elevM: 600,
    movingSec: i < 40 ? 11400 : 7800,
    avgWatts: 162,
    npWatts: 175,
    workKj: i < 10 ? 2750 : 1850,
    decoupling: 4.2,
    cp: { '5': 682, '15': 638, '30': 496, '60': 374, '300': 242, '1200': 220, '3600': 191 },
    climbBlocks: i < 4 ? 2 : 0,
  })
);
const fRepLowFtp = buildHexagonReport({
  profile: mkProfile(50, 190, 'F'),
  activities: femaleEnduranceRides,
  cohort: { gender: 'F', weightBand: 'ALL', ageGroup: 'ALL', province: '全国' },
  empiricalPool: [],
  isPro: true,
});
const fRepHighFtp = buildHexagonReport({
  profile: mkProfile(50, 240, 'F'),
  activities: femaleEnduranceRides,
  cohort: { gender: 'F', weightBand: 'ALL', ageGroup: 'ALL', province: '全国' },
  empiricalPool: [],
  isPro: true,
});
const durLow = fRepLowFtp.dimensions.find((d) => d.key === 'durability')!;
const durHigh = fRepHighFtp.dimensions.find((d) => d.key === 'durability')!;
const sprF = fRepLowFtp.dimensions.find((d) => d.key === 'sprint')!;
assert.equal(durLow.rawValue, durHigh.rawValue, 'V2 durability must be 100% immune to manual FTP changes');
assert.ok(durLow.percentile >= 92, `Expected 50kg female with 65 long rides & 3.82W/kg CP60 to be Top 8% durability, got ${durLow.percentile}%`);
assert.ok(sprF.percentile >= 65 && sprF.percentile <= 85, `Expected 682W 5s sprint on 50kg female to be realistic Top 15-35%, not Top 4%, got ${sprF.percentile}%`);
assert.ok(
  fRepLowFtp.riderTypeEn === 'GC Contender' || fRepLowFtp.riderTypeEn === 'Pure Climber',
  `Expected GC Contender / Pure Climber for female endurance climber, got ${fRepLowFtp.riderTypeEn}`
);

// 13. One-Time Redeem Code Pool, Single-Use Guard, Renewal Stacking & Production Mock-Pay Lock
const prevDataDir = process.env.DATA_DIR;
const redeemTestDir = path.join(tmpDir, 'redeem-store');
process.env.DATA_DIR = redeemTestDir;
resetRedeemStoreCache();
resetRedeemRateLimiter();
try {
  // Alphabet strictly excludes 0, O, 1, I and prefixes match SKU specs
  for (const ch of ['0', 'O', '1', 'I']) {
    assert.equal(REDEEM_CODE_ALPHABET.includes(ch), false, `Alphabet must omit confusing char ${ch}`);
  }
  const monthCodes = generateOneTimeCodes({ sku: 'pro_month', count: 5, batch: 'test_b1' });
  const quarterCodes = generateOneTimeCodes({ sku: 'pro_quarter', count: 2, batch: 'test_b1' });
  const yearCodes = generateOneTimeCodes({ sku: 'pro_year', count: 2, batch: 'test_b1' });
  const raceCodes = generateOneTimeCodes({ sku: 'pro_race', count: 2, batch: 'test_b1' });
  assert.ok(monthCodes.every((r) => /^CHM-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(r.code) && r.days === 30 && r.priceYuan === 19.9));
  assert.ok(quarterCodes.every((r) => /^CHQ-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(r.code) && r.days === 90 && r.priceYuan === 49.9));
  assert.ok(yearCodes.every((r) => /^CHY-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(r.code) && r.days === 365 && r.priceYuan === 99));
  assert.ok(raceCodes.every((r) => /^CHR-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(r.code) && r.days === 7 && r.priceYuan === 9.9 && r.tier === 'pro_race'));
  assert.equal(MEMBERSHIP_SKUS.pro_race.days, 7);

  const importRes = importRedeemCodes([...monthCodes, ...quarterCodes, ...yearCodes, ...raceCodes]);
  assert.equal(importRes.added, 11);
  const dupImport = importRedeemCodes([monthCodes[0]]);
  assert.equal(dupImport.added, 0);
  assert.equal(dupImport.skipped, 1);

  // Case + whitespace + missing-hyphen tolerance on first redemption
  const targetCode = monthCodes[0].code;
  const messyInput = `  ${targetCode.toLowerCase().replace(/-/g, ' ')}  `;
  const r1 = consumeRedeemCode({ rawCode: messyInput, userId: 'u_alice', allowLegacyCodes: false });
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.equal(r1.channel, 'mbd_redeem');
    assert.equal(r1.sku, 'pro_month');
    assert.equal(r1.days, 30);
    assert.equal(r1.priceYuan, 19.9);
  }

  // Second redemption by same OR another user MUST fail with exact message
  const r2 = consumeRedeemCode({ rawCode: targetCode, userId: 'u_alice', allowLegacyCodes: false });
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.equal(r2.reason, 'already_used');
    assert.equal(r2.error, '该兑换码已被使用');
  }
  const r3 = consumeRedeemCode({ rawCode: targetCode.replace(/-/g, ''), userId: 'u_bob', allowLegacyCodes: false });
  assert.equal(r3.ok, false);
  if (!r3.ok) assert.equal(r3.error, '该兑换码已被使用');

  // Revoked code rejected
  const poolDb = loadRedeemCodesDb();
  poolDb.codes[monthCodes[1].code].revoked = true;
  saveRedeemCodesDb(poolDb);
  const rRev = consumeRedeemCode({ rawCode: monthCodes[1].code, userId: 'u_bob', allowLegacyCodes: false });
  assert.equal(rRev.ok, false);
  if (!rRev.ok) assert.equal(rRev.reason, 'revoked');

  // Legacy code switch respected
  const rLegOff = consumeRedeemCode({ rawCode: 'CYCLINGPRO2026', userId: 'u_bob', allowLegacyCodes: false });
  assert.equal(rLegOff.ok, false);
  const rLegOn = consumeRedeemCode({ rawCode: 'cyclingpro2026', userId: 'u_bob', allowLegacyCodes: true });
  assert.equal(rLegOn.ok, true);
  if (rLegOn.ok) assert.equal(rLegOn.channel, 'redeem');

  // Renewal expiry stacking & non-downgrade protection
  const baseNow = Date.UTC(2026, 11, 29, 0, 0, 0);
  const firstGrant = computeStackedMembership({
    currentTier: 'free',
    currentExpiresAt: null,
    addTier: 'pro',
    addDays: 30,
    nowMs: baseNow,
  });
  assert.equal(firstGrant.extended, false);
  const stackedGrant = computeStackedMembership({
    currentTier: firstGrant.membership,
    currentExpiresAt: firstGrant.proExpiresAt,
    addTier: 'pro',
    addDays: 90,
    nowMs: baseNow,
  });
  assert.equal(stackedGrant.extended, true);
  const totalDays = Math.round((Date.parse(stackedGrant.proExpiresAt) - baseNow) / 86_400_000);
  assert.equal(totalDays, 120, `Expected stacked 30+90=120 days, got ${totalDays}`);

  const noDowngrade = computeStackedMembership({
    currentTier: 'pro',
    currentExpiresAt: stackedGrant.proExpiresAt,
    addTier: 'pro_race',
    addDays: 7,
    nowMs: baseNow,
  });
  assert.equal(noDowngrade.membership, 'pro', 'Stacking 7-day pro_race must never downgrade active pro');
  assert.equal(Math.round((Date.parse(noDowngrade.proExpiresAt) - baseNow) / 86_400_000), 127);

  // Brute-force rate limiter blocks after 8 failures in 10 minutes
  for (let i = 0; i < 8; i++) {
    assert.equal(checkRedeemRateLimit('user:brute', 8, baseNow + i * 1000).allowed, true);
    recordRedeemFailure('user:brute', baseNow + i * 1000);
  }
  assert.equal(checkRedeemRateLimit('user:brute', 8, baseNow + 9000).allowed, false);
  assert.equal(checkRedeemRateLimit('user:brute', 8, baseNow + 11 * 60_000).allowed, true);

  // Production mock payment MUST be disabled when no real merchant configured
  assert.equal(
    resolveDomesticPayPolicy({ nodeEnv: 'production', realPayConfigured: false }).mockPayAllowed,
    false
  );
  assert.equal(
    resolveDomesticPayPolicy({ nodeEnv: 'development', realPayConfigured: false }).mockPayAllowed,
    true
  );
} finally {
  if (prevDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prevDataDir;
  resetRedeemStoreCache();
  resetRedeemRateLimiter();
}

// 14. FIT Parser async signature + corrupted/missing-options safe rejection & error taxonomy regression
await (async () => {
  await assert.rejects(
    () => parseFitActivityBuffer(Buffer.from('not-a-valid-fit-binary-at-all-0123456789'), { filename: 'bad.fit', ftp: 220 }),
    (err: unknown) => {
      const msg = String((err as any)?.message || err);
      assert.ok(!/cannot read properties of undefined/i.test(msg), `Must not throw undefined deref: ${msg}`);
      assert.equal(classifyErrorCategory(err), 'fit_parse');
      assert.equal(classifyClientError(err), 'fit_parse');
      return true;
    }
  );
  await assert.rejects(
    () => (parseFitActivityBuffer as any)(Buffer.from('corrupt-bytes-no-options-0123456789'), undefined),
    (err: unknown) => {
      const msg = String((err as any)?.message || err);
      assert.ok(!/cannot read properties of undefined/i.test(msg), `Missing options must fall back safely: ${msg}`);
      assert.equal(classifyErrorCategory(err), 'fit_parse');
      return true;
    }
  );

  // Error classifier false-positive regression: words containing "pro" must NEVER map to pro_required
  for (const falsePositive of [
    new TypeError("Cannot read properties of undefined (reading 'replace')"),
    new Error('proxy connection reset'),
    new Error('profile payload malformed'),
    new Error('protocol mismatch during handshake'),
  ]) {
    assert.notEqual(classifyErrorCategory(falsePositive), 'pro_required', `Server misclassified: ${falsePositive.message}`);
    assert.notEqual(classifyClientError(falsePositive), 'pro_required', `Client misclassified: ${falsePositive.message}`);
  }
  assert.equal(
    classifyErrorCategory(new TypeError("Cannot read properties of undefined (reading 'replace')")),
    'type_error'
  );
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (401)')), 'http_401');
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (403)')), 'http_403');
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (429)')), 'http_429');
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (502)')), 'http_502');
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (504)')), 'http_504');
  assert.equal(classifyErrorCategory({ code: 'MOCK_PAY_DISABLED', message: '线上已关闭模拟支付' }), 'mock_pay_disabled');
  assert.equal(classifyErrorCategory({ code: 'PRO_REQUIRED', message: '请升级' }), 'pro_required');
  assert.equal(classifyErrorCategory(new Error('AI 灵活营养师为 Pro 会员专属功能，请先升级 Pro 解锁')), 'pro_required');
  assert.equal(classifyClientError(new Error('请求失败 (429)')), 'http_429');
  assert.equal(classifyClientError({ code: 'MOCK_PAY_DISABLED', message: '线上已关闭模拟支付' }), 'mock_pay_disabled');
  assert.equal(classifyClientError(new Error('请先解锁 Pro 功能')), 'pro_required');
  assert.equal(classifyClientError(new Error('该兑换码已被使用')), 'redeem_used');
})();

// 15. Corrupted `{}` FIT-Promise activity self-healing in users-db.json, upsertRealActivities & offlineCache
{
  assert.equal(sanitizeActivityRecord({}), null, 'Empty Promise artifact `{}` must be dropped');
  assert.equal(sanitizeActivityRecord({ id: 'x' }), null, 'Missing date must be dropped');
  const cleanedFront = sanitizeClientActivities([
    {} as any,
    null as any,
    { id: 'icu_1', date: '2026-12-20', movingSec: 3600 } as any,
  ]);
  assert.equal(cleanedFront.length, 1);
  assert.deepEqual(cleanedFront[0].workBlocks, []);
  assert.equal(cleanedFront[0].name, '骑行 (2026-12-20)');

  const cleanApp = sanitizeClientAppState({
    profile: { id: 'u1', nickname: '骑友', gender: 'M', ageGroup: '30-39', weightKg: 70, province: '浙江', ftp: 220, membership: 'free' },
    connections: { icu: { connected: true }, strava: { connected: false } },
    stravaWritebackSettings: settings,
    stravaRateLimit: { shortUsage: 0, shortLimit: 100, dailyUsage: 0, dailyLimit: 1000, updatedAt: '' },
    writebackLogs: [],
    activities: [{} as any, sampleActivity],
    activePlan: null,
    orders: [],
  });
  assert.ok(cleanApp);
  assert.equal(cleanApp!.activities.length, 1);
  assert.equal(cleanApp!.activities[0].id, sampleActivity.id);

  const prevDir = process.env.DATA_DIR;
  const healDir = path.join(tmpDir, 'heal-store');
  process.env.DATA_DIR = healDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'heal@example.com', accountKind: 'email', nickname: 'Heal' });
    // Inject legacy corrupted `{}` records directly on disk as happened before 2d95ea4
    const dbPath = path.join(healDir, 'users-db.json');
    const rawDb = JSON.parse(fs.readFileSync(dbPath, 'utf-8'));
    rawDb.users[u.id].state.activities = [{}, {}, sampleActivity];
    fs.writeFileSync(dbPath, JSON.stringify(rawDb));

    resetMultiUserDbCache();
    const reloaded = loadMultiUserDb();
    assert.equal(reloaded.users[u.id].state.activities.length, 1, 'loadMultiUserDb must strip `{}` records on startup');
    const safeClient = getSafeClientState(u.id);
    assert.equal(safeClient.activities.length, 1);
    // upsertRealActivities must never throw TypeError on b.date.localeCompare
    const upRes = upsertRealActivities(u.id, [{} as any, sampleActivity]);
    assert.equal(upRes.totalReal, 1);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 16. FTP Estimator Maximal-Envelope Discipline: reject sub-maximal Z2 60m & intermittent 45m Over-Under w/ rest valleys,
//     preserve genuine maximal climbs + upper-convex-hull 2-param CP, and enforce headline === [主锚点] consistency
{
  const mkCp = (d: number, w: number, startSec: number, id: string, date: string, name: string) => ({
    durationSec: d,
    watts: w,
    startSec,
    endSec: startSec + d,
    activityId: id,
    activityDate: date,
    activityName: name,
  });

  // Simulated Over-Under 3x12m @ ~209W with two 5m @ 116W Z1 recovery valleys
  const overUnderPreview = Array.from({ length: 80 }, (_, idx) => {
    const t = idx * 60;
    const inRest = (t >= 1920 && t <= 2220) || (t >= 2940 && t <= 3240);
    return { t, w: inRest ? 116 : t >= 1200 && t <= 3960 ? 208 : 130, hr: inRest ? 132 : 168 };
  });

  const realWorldMix: ActivityRecord[] = [
    mkAct({
      id: 'zwift_z2',
      distKm: 77.6,
      elevM: 117,
      movingSec: 7232,
      avgWatts: 169,
      npWatts: 171,
      cp: {},
    }),
    {
      ...mkAct({ id: 'zwift_ou', distKm: 56.4, elevM: 85, movingSec: 5447, avgWatts: 160, npWatts: 174, cp: {} }),
      sportType: 'VirtualRide',
      name: 'Zwift - Over-Under 3×12分',
      date: '2026-12-23',
      cpWindows: {
        '1800': mkCp(1800, 191.1, 1140, 'zwift_ou', '2026-12-23', 'Zwift - Over-Under 3×12分'),
        '2700': mkCp(2700, 188.1, 1200, 'zwift_ou', '2026-12-23', 'Zwift - Over-Under 3×12分'),
        '3600': mkCp(3600, 176.1, 400, 'zwift_ou', '2026-12-23', 'Zwift - Over-Under 3×12分'),
      },
      streamPreview: overUnderPreview,
    },
    {
      ...mkAct({ id: 'tempo_5h', distKm: 122.4, elevM: 2376, movingSec: 19017, avgWatts: 115, npWatts: 162, cp: {} }),
      name: '户外爬坡日',
      date: '2026-11-15',
      cpWindows: {
        '1800': mkCp(1800, 197.6, 11605, 'tempo_5h', '2026-11-15', '户外爬坡日'),
      },
    },
    {
      ...mkAct({ id: 'shaoxing_20m', distKm: 102.4, elevM: 1958, movingSec: 18009, avgWatts: 86, npWatts: 141, cp: {} }),
      name: '绍兴市 骑行',
      date: '2026-11-01',
      cpWindows: {
        '1200': mkCp(1200, 213.5, 13252, 'shaoxing_20m', '2026-11-01', '绍兴市 骑行'),
      },
    },
    {
      ...mkAct({ id: 'outdoor_12m', distKm: 102, elevM: 1351, movingSec: 14288, avgWatts: 108, npWatts: 162, cp: {} }),
      name: '长Z2｜3小时40分',
      date: '2026-10-11',
      cpWindows: {
        '720': mkCp(720, 229.4, 9971, 'outdoor_12m', '2026-10-11', '长Z2｜3小时40分'),
      },
    },
    {
      ...mkAct({ id: 'outdoor_8m', distKm: 115, elevM: 2360, movingSec: 18735, avgWatts: 111, npWatts: 159, cp: {} }),
      name: '拉扯模拟',
      date: '2026-11-07',
      cpWindows: {
        '300': mkCp(300, 240.1, 2492, 'outdoor_8m', '2026-11-07', '拉扯模拟'),
        '480': mkCp(480, 234.5, 2420, 'outdoor_8m', '2026-11-07', '拉扯模拟'),
      },
    },
    {
      ...mkAct({ id: 'attack_3m', distKm: 208, elevM: 439, movingSec: 22719, avgWatts: 126, npWatts: 155, cp: {} }),
      name: '自行车',
      date: '2026-12-05',
      cpWindows: {
        '180': mkCp(180, 270.8, 14388, 'attack_3m', '2026-12-05', '自行车'),
      },
    },
  ];
  realWorldMix[0].name = 'Zwift - Tempus Fugit';
  realWorldMix[0].date = '2026-11-14';
  realWorldMix[0].sportType = 'VirtualRide';
  realWorldMix[0].cpWindows = {
    '3600': mkCp(3600, 179.0, 3585, 'zwift_z2', '2026-11-14', 'Zwift - Tempus Fugit'),
  };

  const est90 = estimateCurrentFtp({
    activities: realWorldMix,
    currentFtp: 210,
    weightKg: 50,
    lookbackDays: 90,
    nowMs: Date.UTC(2026, 11, 29, 4, 0, 0),
  });
  assert.equal(est90.candidates.some((c) => c.id === 'cp60'), false, 'Sub-maximal 179W Z2 60m MUST NOT be listed as FTP basis');
  assert.equal(est90.candidates.some((c) => c.id === 'cp45'), false, 'Intermittent 188W Over-Under 45m MUST NOT be listed as FTP basis');
  assert.equal(est90.candidates.some((c) => c.id === 'cp30'), false, 'Sub-maximal 198W tempo 30m MUST NOT be listed as FTP basis');
  assert.ok(est90.candidates.some((c) => c.id === 'cp_model'), 'Upper-convex-hull 2-param CP model must fit cleanly');
  assert.ok(est90.candidates.some((c) => c.id === 'cp20'), 'Maximal 20m climb must be retained');
  assert.equal(est90.candidates[0].id, est90.primaryAnchorId, 'Primary anchor must be displayed first');
  assert.equal(est90.candidates[0].estimatedFtp, est90.estimatedFtp, 'Headline eFTP must exactly match [主锚点] wattage');
  assert.ok(est90.estimatedFtp! >= 205 && est90.estimatedFtp! <= 210, `Expected ~207W, got ${est90.estimatedFtp}`);
  assert.ok(est90.excludedSubmaximalNote?.includes('60m'), 'Should explain why sub-maximal longer windows were filtered');
  const cp12Row = est90.candidates.find((c) => c.id === 'cp12');
  assert.ok(cp12Row?.windowRange?.includes('02:46:11'), 'Must attach exact elapsed segment clock range');
  assert.ok(cp12Row?.note?.includes('计划课表'), 'Must clarify when ICU copied a Z2 planned workout title onto an outdoor climb ride');
}

// 17. Strava Writeback Repeat-Preview Fix, Live Handwritten Note Extraction & User Custom Template Engine
{
  // (a) Repeat preview after first writeback (`previouslyWrittenHash` exists + plain note without markers)
  //     MUST always render full CyclingHub report block when `forceRewrite: true` (preview mode),
  //     while background webhook (`forceRewrite: false`) still respects user opt-out!
  const socialSettings = {
    enabled: true,
    template: 'social_minimal' as const,
    position: 'append' as const,
    includeSignature: true,
    includeShareLink: false,
  };
  const renderedSocial = renderRiduckBlock(sampleActivity, socialSettings);
  assert.ok(renderedSocial.blockText.includes(MARKER_START));

  const webhookOptOut = mergeStravaDescription({
    existingDescription: '今天室内有氧2小时',
    blockText: renderedSocial.blockText,
    payloadHash: renderedSocial.payloadHash,
    position: 'append',
    previouslyWrittenHash: 'prev_hash_123456',
    forceRewrite: false,
  });
  assert.equal(webhookOptOut.changed, false);
  assert.equal(webhookOptOut.skippedReason, 'user_removed_block');

  const repeatPreviewMerge = mergeStravaDescription({
    existingDescription: '今天室内有氧2小时',
    blockText: renderedSocial.blockText,
    payloadHash: renderedSocial.payloadHash,
    position: 'append',
    previouslyWrittenHash: 'prev_hash_123456',
    forceRewrite: true,
  });
  assert.equal(repeatPreviewMerge.changed, true);
  assert.ok(
    repeatPreviewMerge.mergedDescription.includes(MARKER_START) &&
      repeatPreviewMerge.mergedDescription.includes('今天室内有氧2小时'),
    'Preview after first sync must NEVER be empty!'
  );

  // (b) extractUserHandwrittenNote strips CyclingHub report block while keeping handwritten text before/after
  const onlyReport = extractUserHandwrittenNote(renderedSocial.blockText);
  assert.equal(onlyReport.hasCyclingHubBlock, true);
  assert.equal(onlyReport.userNote, '', 'Ride with only CyclingHub block must extract empty handwritten note');

  const mixedDesc = `早起龙井爬坡两趟，状态回暖！\n\n${renderedSocial.blockText}\n\n#杭州骑行`;
  const extractedMixed = extractUserHandwrittenNote(mixedDesc);
  assert.equal(extractedMixed.hasCyclingHubBlock, true);
  assert.equal(extractedMixed.userNote, '早起龙井爬坡两趟，状态回暖！\n\n#杭州骑行');
  assert.ok(!extractedMixed.userNote.includes(MARKER_START) && !extractedMixed.userNote.includes(MARKER_END));

  const untouchedDesc = extractUserHandwrittenNote('Zwift Z2 轻松踩 2 小时');
  assert.equal(untouchedDesc.hasCyclingHubBlock, false);
  assert.equal(untouchedDesc.userNote, 'Zwift Z2 轻松踩 2 小时');

  // (c) Custom template variable substitution & automatic pruning of unavailable optional clauses/lines
  const noHrNoBlockRide: ActivityRecord = {
    ...sampleActivity,
    avgHr: null,
    decouplingPct: null,
    workBlocks: [],
  };
  const customRendered = renderRiduckBlock(
    noHrNoBlockRide,
    {
      enabled: true,
      template: 'custom',
      customTemplate: `${DEFAULT_CUSTOM_WRITEBACK_TEMPLATE}\n🤖 点评: {ai_comment}`,
      position: 'append',
      includeSignature: false,
      includeShareLink: false,
    },
    { aiOneLiner: '有氧底子扎实，注意补水。' }
  );
  assert.ok(customRendered.blockText.includes(`🚴 ${noHrNoBlockRide.distanceKm} km`), 'Must render distance');
  assert.ok(customRendered.blockText.includes(`NP ${Math.round(noHrNoBlockRide.npWatts)}W`), 'Must render NP');
  assert.ok(customRendered.blockText.includes('碗米饭'), 'Must render rice equivalent');
  assert.ok(customRendered.blockText.includes('🤖 点评: 有氧底子扎实，注意补水。'), 'Must render AI comment token');
  assert.ok(!customRendered.blockText.includes('心率'), 'Missing avgHr clause `· 心率 {avg_hr}` must drop cleanly');
  assert.ok(!customRendered.blockText.includes('核心分段'), 'Empty workBlocks line must drop cleanly');
}

// 18. FIT V2 Binary Workout Encoder Round-Trip (%FTP vs Watts, Repeat Folding, Cadence, UTF-8) + .MRC/.ERG + Cheat Card
await (async () => {
  const FitParserCtor = (FitParserModule as any).default || FitParserModule;
  const parseFit = (bytes: Uint8Array) =>
    new Promise<any>((resolve, reject) => {
      const p = new FitParserCtor({ force: true, mode: 'list' });
      p.parse(Buffer.from(bytes), (err: any, data: any) => (err ? reject(err) : resolve(data)));
    });

  const pctBytes = buildFitWorkoutBytes(repeatFixtureWorkout, 240, {
    powerMode: 'pct_ftp',
    foldRepeats: true,
    splitRamps: true,
  });
  const pctParsed = await parseFit(pctBytes);
  assert.equal(pctParsed.messages?.file_id?.[0]?.type, 'workout', 'FIT file_id.type must be workout');
  assert.equal(pctParsed.messages?.workout?.[0]?.sport, 'cycling');
  assert.equal(pctParsed.messages?.workout?.[0]?.wkt_name, '爬坡阈值 3×15m', 'UTF-8 Chinese workout name must round-trip');
  const pctSteps: any[] = pctParsed.messages?.workout_step || [];
  const repeatStep = pctSteps.find((s) => s.duration_type === 'repeat_until_steps_cmplt');
  assert.ok(repeatStep, 'FIT V2 must encode native repeat_until_steps_cmplt step');
  assert.equal(repeatStep.target_value, 3, 'Repeat count must equal 3');
  assert.equal(repeatStep.duration_value, 3, 'Repeat loop must jump back to step index 3 (SweetSpot)');
  const powerWorkStep = pctSteps.find((s) => s.wkt_step_name === 'SweetSpot');
  assert.ok(powerWorkStep, 'Should preserve SweetSpot step name');
  assert.ok(
    powerWorkStep.custom_target_value_low >= 85 && powerWorkStep.custom_target_value_low <= 90,
    `%FTP mode MUST encode integer %FTP <1000 (expected ~87, got ${powerWorkStep.custom_target_value_low})`
  );
  assert.ok(
    powerWorkStep.custom_target_value_high >= 91 && powerWorkStep.custom_target_value_high <= 96,
    `%FTP high target must be ~93, got ${powerWorkStep.custom_target_value_high}`
  );
  assert.equal(powerWorkStep.secondary_target_type, 'cadence', 'Cadence secondary target must round-trip');
  assert.equal(powerWorkStep.secondary_custom_target_value_low, 80);
  assert.equal(powerWorkStep.secondary_custom_target_value_high, 90);

  // Absolute watts mode must encode watts + 1000
  const wattBytes = buildFitWorkoutBytes(repeatFixtureWorkout, 240, {
    powerMode: 'watts',
    foldRepeats: true,
    splitRamps: false,
  });
  const wattParsed = await parseFit(wattBytes);
  const wattWorkStep = (wattParsed.messages?.workout_step || []).find((s: any) => s.wkt_step_name === 'SweetSpot');
  assert.ok(wattWorkStep && wattWorkStep.custom_target_value_low >= 1200 && wattWorkStep.custom_target_value_low <= 1220);

  // ASCII fallback name check & inspection stats
  const asciiBytes = buildFitWorkoutBytes(repeatFixtureWorkout, 240, { asciiNameOnly: true });
  const asciiParsed = await parseFit(asciiBytes);
  assert.ok(/^[\x20-\x7e]+$/.test(asciiParsed.messages?.workout?.[0]?.wkt_name || ''), 'ASCII mode must strip non-ASCII');
  const insp = inspectFitWorkoutPlan(repeatFixtureWorkout, 240, { powerMode: 'pct_ftp', foldRepeats: true });
  assert.equal(insp.repeatGroupCount, 1);
  assert.equal(insp.hasCadence, true);
  assert.ok(insp.encodedStepCount < insp.rawStepCount + 5);

  // .MRC / .ERG / Cheat Card checks
  const mrc = buildMrcText(repeatFixtureWorkout);
  assert.ok(mrc.includes('MINUTES PERCENT') && mrc.includes('[COURSE DATA]'));
  const erg = buildErgText(repeatFixtureWorkout, 240);
  assert.ok(erg.includes('MINUTES WATTS') && erg.includes('FTP = 240'));
  const cheat = buildCheatCardSummary(repeatFixtureWorkout, 240);
  assert.ok(cheat.oneLiner.includes('3×('), `Expected compressed repeat formula, got: ${cheat.oneLiner}`);
  assert.ok(cheat.oneLiner.includes('热身 15m 50→70%'), `Expected warmup ramp direction, got: ${cheat.oneLiner}`);
  assert.ok(cheat.oneLiner.includes('冷身 15m 70→50%'), `Expected cooldown ramp direction 70→50%, got: ${cheat.oneLiner}`);
  assert.ok(cheat.plainText.includes('FTP 240W'));
})();

// 19. ZIP Extractor + UTC+8 Early-Morning Date Calibration + SHA-256 & VirtualRide Dedup
await (async () => {
  // Build minimal valid compressed ZIP (method 8 deflate) containing 2 .fit files + macOS junk + txt
  const buildTestZip = (entries: Array<{ name: string; data: Uint8Array; deflate?: boolean }>): Uint8Array => {
    const localChunks: Buffer[] = [];
    const centralChunks: Buffer[] = [];
    let offset = 0;
    for (const ent of entries) {
      const nameBuf = Buffer.from(ent.name, 'utf-8');
      const rawBuf = Buffer.from(ent.data);
      const compBuf = ent.deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
      const method = ent.deflate ? 8 : 0;

      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(method, 8);
      lh.writeUInt32LE(compBuf.length, 18);
      lh.writeUInt32LE(rawBuf.length, 22);
      lh.writeUInt16LE(nameBuf.length, 26);
      localChunks.push(lh, nameBuf, compBuf);

      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0);
      ch.writeUInt16LE(20, 4);
      ch.writeUInt16LE(20, 6);
      ch.writeUInt16LE(method, 10);
      ch.writeUInt32LE(compBuf.length, 20);
      ch.writeUInt32LE(rawBuf.length, 24);
      ch.writeUInt16LE(nameBuf.length, 28);
      ch.writeUInt32LE(offset, 42);
      centralChunks.push(ch, nameBuf);

      offset += lh.length + nameBuf.length + compBuf.length;
    }
    const cdBuf = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...localChunks, cdBuf, eocd]));
  };

  const payloadA = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const payloadB = new Uint8Array([99, 98, 97, 96, 95, 94, 93, 92]);
  const zipBytes = buildTestZip([
    { name: 'rides/morning.fit', data: payloadA, deflate: true },
    { name: 'rides/evening.FIT', data: payloadB, deflate: false },
    { name: '__MACOSX/rides/._morning.fit', data: new Uint8Array([0, 0]), deflate: false },
    { name: 'readme.txt', data: Buffer.from('hello'), deflate: false },
  ]);
  const extracted = await extractFitFilesFromZip(zipBytes);
  assert.equal(extracted.files.length, 2, 'Should extract only the 2 real .fit entries');
  assert.equal(extracted.skippedNonFit, 1);
  assert.deepEqual(Array.from(extracted.files[0].bytes), Array.from(payloadA));
  assert.deepEqual(Array.from(extracted.files[1].bytes), Array.from(payloadB));

  // Early-morning Beijing ride (06:30+08 = 22:30 UTC previous day) MUST resolve to 2026-12-27
  assert.equal(formatLocalYmd(new Date('2026-12-26T22:30:00.000Z'), 480), '2026-12-27');
  assert.equal(formatLocalYmd(new Date('2026-12-27T15:59:00.000Z'), 480), '2026-12-27');

  // SHA-256 idempotent skip + two same-day VirtualRides with distinct startEpochSec MUST NOT collide
  const prevDir = process.env.DATA_DIR;
  const dedupDir = path.join(tmpDir, 'dedup-store');
  process.env.DATA_DIR = dedupDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'dedup@example.com', accountKind: 'email', nickname: 'Dedup' });
    const vrMorning: ActivityRecord = {
      ...sampleActivity,
      id: 'fit_aaaa1111bbbb2222',
      name: '晨骑骑行台',
      date: '2026-12-27',
      sportType: 'VirtualRide',
      originProvider: 'fit_upload',
      distanceKm: 0,
      movingSec: 3600,
      avgWatts: 180,
      fitSha256: 'aaaa1111bbbb2222cccc3333dddd4444',
      startEpochSec: 1798324200,
    };
    const vrEvening: ActivityRecord = {
      ...vrMorning,
      id: 'fit_eeee5555ffff6666',
      name: '晚骑骑行台',
      avgWatts: 210,
      fitSha256: 'eeee5555ffff66667777888899990000',
      startEpochSec: 1798367400, // 12h later
    };
    const r1 = upsertRealActivities(u.id, [vrMorning]);
    assert.equal(r1.added, 1);
    const rDup = upsertRealActivities(u.id, [vrMorning]);
    assert.equal(rDup.added, 0);
    assert.equal(rDup.skippedDuplicates, 1, 'Same fitSha256 must skip idempotently');
    const r2 = upsertRealActivities(u.id, [vrEvening]);
    assert.equal(r2.added, 1, 'Second distinct same-day VirtualRide must NOT collide');
    assert.equal(r2.totalReal, 2);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
})();

// 20. Native Training Calendar Engine & CRUD Persistence (Free independent scheduling + RacePlan integration + Weekly telemetry)
{
  const prevDir = process.env.DATA_DIR;
  const calDir = path.join(tmpDir, 'cal-store');
  process.env.DATA_DIR = calDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'cal@example.com', accountKind: 'email', nickname: 'CalRider' });
    const added = addScheduledWorkout(u.id, {
      date: '2026-12-29',
      source: 'library',
      workoutId: repeatFixtureWorkout.id,
      workout: repeatFixtureWorkout,
      title: repeatFixtureWorkout.name,
    });
    assert.ok(added.id.startsWith('sched_'));
    const moved = updateScheduledWorkout(u.id, added.id, { date: '2026-12-30' });
    assert.equal(moved?.date, '2026-12-30');

    const safeState = getSafeClientState(u.id);
    assert.equal(safeState.scheduledWorkouts.length, 1);

    const freeProfile: AthleteProfile = { ...profile, membership: 'free' };

    // Unapplied draft plan must NOT project onto Training Calendar until explicitly applied
    const draftCalPayload = buildCalendarRangePayload({
      profile: freeProfile,
      activities: [{ ...sampleActivity, date: '2026-12-30', movingSec: 5200, tss: 120 }],
      activePlan: { ...plan, appliedToCalendar: false },
      scheduledWorkouts: safeState.scheduledWorkouts,
      nutritionGoal: 'maintain',
      from: '2026-12-28',
      to: '2027-01-10',
      today: '2026-12-30',
    });
    assert.equal(draftCalPayload.hasActivePlan, false, 'Draft plan must not mark hasActivePlan');
    assert.equal(draftCalPayload.hasDraftPlan, true, 'Draft plan must report hasDraftPlan');
    assert.equal(
      draftCalPayload.plannedEntries.some((e) => e.origin === 'race_plan'),
      false,
      'Unapplied draft plan days must NOT appear on calendar'
    );

    const calPayload = buildCalendarRangePayload({
      profile: freeProfile,
      activities: [{ ...sampleActivity, date: '2026-12-30', movingSec: 5200, tss: 120 }],
      activePlan: { ...plan, appliedToCalendar: true },
      scheduledWorkouts: safeState.scheduledWorkouts,
      nutritionGoal: 'maintain',
      from: '2026-12-28',
      to: '2027-01-10',
      today: '2026-12-30',
    });
    assert.equal(calPayload.hasActivePlan, true, 'Applied plan must activate on calendar');
    const matchedSched = calPayload.plannedEntries.find((e) => e.id === added.id);
    assert.ok(matchedSched, 'Independent scheduled workout must appear on calendar');
    assert.equal(matchedSched!.lockedForFree, false, 'Independent scheduled workouts MUST remain 100% free');
    assert.equal(matchedSched!.status, 'completed', 'Same-day matching actual ride should auto-mark completed');

    const week2RacePlan = calPayload.plannedEntries.find((e) => e.origin === 'race_plan' && (e.weekIndex || 1) >= 2);
    if (week2RacePlan) {
      assert.equal(week2RacePlan.lockedForFree, true, 'AI race plan week 2+ stays Pro-gated for free users');
    }

    assert.equal(calPayload.weekSummaries.length, 2);
    const w1 = calPayload.weekSummaries[0];
    assert.ok(w1.actualTss >= 120 && w1.plannedTss > 0);
    assert.equal(w1.strainSplit.lowPct + w1.strainSplit.thresholdPct + w1.strainSplit.highPct, 100);
    assert.ok(calPayload.nutritionByDate['2026-12-30'].kcal >= 1500);

    // ICU planned event parser + idempotent calendar upsert & prune
    const parsedDocEvent = parseIcuCalendarEventToWorkout(
      {
        id: 771001,
        category: 'WORKOUT',
        type: 'Ride',
        start_date_local: '2027-01-02T00:00:00',
        name: 'Sweet Spot 3x10',
        description: 'Coach assigned sweet spot',
        workout_doc: {
          ftp: 220,
          steps: [
            { duration: 600, warmup: true, ramp: true, power: { start: 50, end: 75, units: '%ftp' } },
            {
              reps: 3,
              steps: [
                { duration: 600, power: { value: 90, units: '%ftp' }, cadence: { value: 88, units: 'cadence' } },
                { duration: 180, power: { value: 55, units: '%ftp' } },
              ],
            },
            { duration: 360, cooldown: true, ramp: true, power: { start: 65, end: 45, units: '%ftp' } },
          ],
        },
      },
      220
    );
    assert.ok(parsedDocEvent, 'Structured ICU workout_doc event must parse');
    assert.equal(parsedDocEvent!.workout.duration_seconds, 600 + 3 * 780 + 360);
    assert.ok(parsedDocEvent!.workout.normalized_power_pct > 0.78 && parsedDocEvent!.workout.normalized_power_pct < 0.92);

    const parsedDslEvent = parseIcuCalendarEventToWorkout(
      {
        id: 771002,
        category: 'WORKOUT',
        type: 'VirtualRide',
        start_date_local: '2027-01-04T08:00:00',
        name: 'VO2 4x3m',
        description: 'VO2 session\n\nWarmup\n- 10m 55% ftp\n\n4x\n- 3m 112% ftp 95rpm\n- 3m 50% ftp\n\nCooldown\n- 8m 50% ftp',
      },
      220
    );
    assert.ok(parsedDslEvent, 'DSL-only ICU event must parse');
    assert.equal(parsedDslEvent!.workout.duration_seconds, 600 + 4 * 360 + 480);
    assert.equal(parsedDslEvent!.workout.category, 'vo2max');

    assert.equal(
      parseIcuCalendarEventToWorkout(
        { id: 771003, category: 'WORKOUT', type: 'Run', start_date_local: '2027-01-05T00:00:00', moving_time: 3600 },
        220
      ),
      null,
      'Non-cycling Run workouts must be skipped'
    );

    const sync1 = upsertImportedIcuScheduledWorkouts(
      u.id,
      [parsedDocEvent!, parsedDslEvent!],
      { from: '2027-01-01', to: '2027-01-10' }
    );
    assert.equal(sync1.added, 2);
    assert.equal(sync1.updated, 0);

    const sync2 = upsertImportedIcuScheduledWorkouts(
      u.id,
      [parsedDocEvent!],
      { from: '2027-01-01', to: '2027-01-10' }
    );
    assert.equal(sync2.added, 0);
    assert.equal(sync2.updated, 1);
    assert.equal(sync2.removed, 1, 'Deleted ICU event inside queried window must be pruned');

    assert.equal(deleteScheduledWorkout(u.id, added.id), true);
    assert.equal(getSafeClientState(u.id).scheduledWorkouts.length, 1);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 21. Cross-Provider Split Account Lossless Merge (Strava Pro account + ICU free account -> unified Pro + dual connections + session re-pointing)
{
  const prevDir = process.env.DATA_DIR;
  const mergeDir = path.join(tmpDir, 'merge-store');
  process.env.DATA_DIR = mergeDir;
  resetMultiUserDbCache();
  try {
    // User originally logged in via Strava (no email returned by Strava) and redeemed Pro
    const { user: stravaAcc } = findOrCreateOAuthUser({
      provider: 'strava',
      athleteId: '88812345',
      nickname: '骑友甲',
    });
    saveConnectionTokens(stravaAcc.id, 'strava', {
      accessToken: 'strava_acc_tok',
      refreshToken: 'strava_ref_tok',
      expiresAt: Math.floor(Date.now() / 1000) + 7200,
      athleteId: '88812345',
      athleteName: '骑友甲',
    });
    const stA = getUserState(stravaAcc.id);
    stA.profile.membership = 'pro';
    stA.profile.proExpiresAt = '2027-12-28T00:00:00.000Z';
    stA.usedRedeemCodes = ['CHY-ABCD-EFGH'];
    stA.activities = [{ ...sampleActivity, id: 'strava_9001', date: '2026-12-20' }];
    saveUserState(stravaAcc.id, stA);

    // Later on another device, user logged in via Intervals.icu (creating a second account without Pro or Strava)
    const { user: icuAcc } = findOrCreateOAuthUser({
      provider: 'icu',
      athleteId: 'i999111',
      email: 'riderA@example.com',
      nickname: 'RiderA',
    });
    assert.notEqual(icuAcc.id, stravaAcc.id);
    saveConnectionTokens(icuAcc.id, 'icu', {
      accessToken: 'icu_acc_tok',
      athleteId: 'i999111',
      athleteName: 'RiderA',
    });
    const icuSessionTok = createSessionForUser(icuAcc.id);
    upsertRealActivities(icuAcc.id, [{ ...sampleActivity, id: 'icu_7001', date: '2026-12-25' }]);

    // When user binds Strava while logged into icuAcc, resolveAndMergeProviderAccount MUST merge both accounts!
    const mergedId = resolveAndMergeProviderAccount({
      existingUserId: icuAcc.id,
      provider: 'strava',
      athleteId: '88812345',
    });
    assert.equal(mergedId, stravaAcc.id, 'Pro account must survive as canonical userId');
    const unified = getSafeClientState(mergedId);
    assert.equal(unified.profile.membership, 'pro', 'Pro membership must be recovered after merge');
    assert.equal(unified.profile.proExpiresAt, '2027-12-28T00:00:00.000Z');
    assert.equal(unified.connections.icu.connected, true, 'ICU connection must be preserved');
    assert.equal(unified.connections.strava.connected, true, 'Strava connection must be preserved');
    assert.equal(unified.activities.length, 2, 'Rides from both accounts must be merged without loss');
    assert.equal(
      resolveSessionUser(icuSessionTok)?.id,
      mergedId,
      'Existing browser session cookie on absorbed account must seamlessly resolve to merged Pro account'
    );
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 22. Real-Time GPX Route Terrain & Climb Physics + 90-Day Ability/Limiter Assessment + Dual-Mode AI Coach Plan
{
  // Build synthetic 45km mountain race GPX: 15km flat (100m) -> 10km 6.5% climb (+650m to 750m) -> 20km descent/flat
  const gpxPts: string[] = [];
  const baseLat = 30.25;
  let lon = 119.8;
  // ~1 deg lon at 30.25N = 96,170m => 0.00208 deg per 200m
  const totalSteps = 225; // 225 * 200m = 45.0 km
  for (let s = 0; s <= totalSteps; s++) {
    const km = s * 0.2;
    let ele = 100;
    if (km > 15 && km <= 25) {
      ele = 100 + (km - 15) * 65; // +65m/km = 6.5% steady climb
    } else if (km > 25 && km <= 35) {
      ele = 750 - (km - 25) * 63; // descent to 120m
    } else if (km > 35) {
      ele = 120;
    }
    // Add realistic ±0.7m GPS barometric ripple to verify 2m hysteresis + spatial smoothing rejects jitter
    const jitter = (s % 2 === 0 ? 0.65 : -0.65);
    gpxPts.push(`<trkpt lat="${baseLat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${(ele + jitter).toFixed(1)}</ele></trkpt>`);
    lon += 200 / 96170;
  }
  const gpxXml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><name><![CDATA[莫干山挑战赛 GPX]]></name><trkseg>${gpxPts.join('')}</trkseg></trk></gpx>`;

  const gpxParsed = analyzeGpxRoute(gpxXml, { ftp: 220, weightKg: 62, fileName: 'moganshan.gpx' });
  assert.equal(gpxParsed.routeName, '莫干山挑战赛 GPX');
  assert.ok(gpxParsed.distanceKm >= 43.5 && gpxParsed.distanceKm <= 46.5, `Expected ~45km, got ${gpxParsed.distanceKm}`);
  assert.ok(
    gpxParsed.elevationGainM >= 610 && gpxParsed.elevationGainM <= 685,
    `Expected smoothed gain ~650m without jitter inflation, got ${gpxParsed.elevationGainM}`
  );
  assert.equal(gpxParsed.recommendedRaceType, 'climb');
  assert.ok(gpxParsed.climbs.length >= 1, 'Must detect the 10km 6.5% mountain climb');
  const mainClimb = gpxParsed.climbs[0];
  assert.ok(mainClimb.lengthKm >= 8.8 && mainClimb.lengthKm <= 11.2);
  assert.ok(mainClimb.avgGradePct >= 5.8 && mainClimb.avgGradePct <= 7.0);
  assert.ok(mainClimb.estMinutes >= 26 && mainClimb.estMinutes <= 50, `Realistic physics climb time: ${mainClimb.estMinutes}m`);
  assert.ok(gpxParsed.profilePoints.length >= 20 && gpxParsed.profilePoints.length <= 135);

  // 90-day assessment must include rides 70 days ago + 6D ability & limiter profile
  const fixedNowMs = Date.UTC(2026, 11, 29, 4, 0, 0);
  const audit90 = buildLast30DaysAudit(
    [
      { ...sampleActivity, id: 'a_recent', date: '2026-12-24', movingSec: 5400, tss: 105 },
      { ...sampleActivity, id: 'a_70d_ago', date: '2026-10-18', movingSec: 7200, tss: 145 },
    ],
    220,
    62,
    fixedNowMs,
    { profile }
  );
  assert.equal(audit90.totalRides, 1, '30-day acute count stays 1');
  assert.equal(audit90.window90d?.totalRides, 2, '90-day window must include the ride from 70 days ago');
  assert.equal(audit90.window90d?.monthlyBuckets.length, 3);
  assert.ok(audit90.abilityProfile?.limiter.key, '90-day assessment must identify primary 6D limiter');
  assert.ok(audit90.abilityProfile?.secondaryLimiter.key, '90-day assessment must identify secondary 6D limiter');

  // Personal Limiter Improvement mode plan (6 weeks, VO2max target)
  const impPlan = generateRacePlan({
    input: {
      goalMode: 'improvement',
      targetLimiter: 'vo2max',
      durationWeeks: 6,
      raceName: 'VO2max 6 周定向突破',
      raceDate: '2027-02-08',
      raceType: 'climb',
      distanceKm: 40,
      elevationM: 600,
      weeklyHours: 8,
      availableDays: [2, 4, 6, 7],
      strengthDays: [3],
      weekendHardRide: false,
      weightKg: 62,
      ftp: 220,
      startDate: '2026-12-29',
    },
    catalog: [repeatFixtureWorkout],
    gender: 'F',
    audit: audit90,
  });
  assert.equal(impPlan.totalWeeks, 6);
  assert.ok(impPlan.phases.some((p) => p.label === '短板攻坚期'));
  assert.ok(impPlan.days.some((d) => d.stimulusTag === 'milestone_retest' && Boolean(d.workout)));

  // GPX Terrain-tailored Race Prep plan
  const gpxPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: gpxParsed.routeName,
      raceDate: '2027-02-15',
      raceType: gpxParsed.recommendedRaceType,
      distanceKm: Math.round(gpxParsed.distanceKm),
      elevationM: gpxParsed.elevationGainM,
      weeklyHours: 9,
      availableDays: [2, 4, 6, 7],
      strengthDays: [3],
      weekendHardRide: false,
      weightKg: 62,
      ftp: 220,
      startDate: '2026-12-29',
      gpxProfile: gpxParsed,
    },
    catalog: [repeatFixtureWorkout],
    gender: 'F',
    audit: audit90,
  });
  assert.ok(
    gpxPlan.days.some((d) => d.stimulusTag === 'gpx_key_climb'),
    'GPX race plan must schedule dedicated gpx_key_climb sessions matching the route decisive climb'
  );

  // 23. Dashboard Workout Slot Resolver: Calendar-Scheduled First (Free & Pro), Pro-Gated Personalized Prescription
  const recoveryCatalogWorkout: Workout = {
    ...repeatFixtureWorkout,
    id: 'cat_recovery_45',
    name: '主动恢复排酸 45m',
    category: 'recovery',
    tags: ['recovery', 'endurance'],
    duration_seconds: 2700,
    normalized_power_pct: 0.56,
  };
  const vo2CatalogWorkout: Workout = {
    ...repeatFixtureWorkout,
    id: 'cat_vo2_60',
    name: 'VO2max 5x4m 突破',
    category: 'vo2max',
    tags: ['vo2max'],
    duration_seconds: 3600,
    normalized_power_pct: 0.88,
  };
  const miniCatalog = [repeatFixtureWorkout, recoveryCatalogWorkout, vo2CatalogWorkout];

  // Free user WITH an already-scheduled calendar workout MUST see that scheduled workout
  const freeWithScheduled = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-29',
    isPro: false,
    profile: { ...profile, membership: 'free' },
    activities: [],
    scheduledWorkouts: [
      {
        id: 'sched_1',
        date: '2026-12-29',
        source: 'icu_import',
        workout: repeatFixtureWorkout,
        title: 'ICU 今日阈值课',
        status: 'planned',
        createdAt: '2026-12-29T00:00:00Z',
        updatedAt: '2026-12-29T00:00:00Z',
      },
    ],
    catalogWorkouts: miniCatalog,
  });
  assert.equal(freeWithScheduled.kind, 'scheduled');
  assert.equal(freeWithScheduled.title, 'ICU 今日阈值课');

  // Free user WITHOUT any scheduled calendar workout MUST hit pro_locked
  const freeWithoutScheduled = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-29',
    isPro: false,
    profile: { ...profile, membership: 'free' },
    activities: [sampleActivity],
    scheduledWorkouts: [],
    catalogWorkouts: miniCatalog,
  });
  assert.equal(freeWithoutScheduled.kind, 'pro_locked');

  // Pro user who already rode 2h (84 TSS) today after 197 + 157 TSS weekend gets Tomorrow's Active Recovery
  const proAfterHeavyBlock = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-29',
    isPro: true,
    profile: { ...profile, membership: 'pro' },
    activities: [
      { ...sampleActivity, id: 'r_today', date: '2026-12-29', movingSec: 7200, tss: 84, countsAsQuality: false },
      { ...sampleActivity, id: 'r_d2', date: '2026-12-27', movingSec: 14460, tss: 197, countsAsQuality: true },
      { ...sampleActivity, id: 'r_d3', date: '2026-12-26', movingSec: 10800, tss: 157, countsAsQuality: true },
    ],
    scheduledWorkouts: [],
    catalogWorkouts: miniCatalog,
    limiterKey: 'vo2max',
  });
  assert.equal(proAfterHeavyBlock.kind, 'personalized');
  assert.equal(proAfterHeavyBlock.isTomorrow, true, 'Already rode 2h today -> should plan tomorrow');
  assert.equal(proAfterHeavyBlock.focusBadge, '主动恢复排酸');
  assert.equal(proAfterHeavyBlock.candidates[0].id, 'cat_recovery_45');

  // Pro user on a fresh day gets Today's Limiter-Targeted Quality Workout
  const proFreshDay = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-29',
    isPro: true,
    profile: { ...profile, membership: 'pro' },
    activities: [
      { ...sampleActivity, id: 'r_old', date: '2026-12-25', movingSec: 3600, tss: 45, countsAsQuality: false },
    ],
    scheduledWorkouts: [],
    catalogWorkouts: miniCatalog,
    limiterKey: 'vo2max',
    limiterLabel: '最大摄氧 (5m VO2max)',
  });
  assert.equal(proFreshDay.kind, 'personalized');
  assert.equal(proFreshDay.isTomorrow, false);
  assert.equal(proFreshDay.focusBadge, '短板补强 · VO2max');
  assert.equal(proFreshDay.candidates[0].id, 'cat_vo2_60');
}

// 24. Post-Ride vs Pre-Ride Nutrition Context (never tell a finished rider pre-ride / on-bike boilerplate!)
{
  const postRideBudget = calculateGoalAwareDailyBudget({
    date: '2026-12-29',
    weightKg: 50,
    gender: 'F',
    goal: 'maintain',
    dayActivities: [
      {
        ...sampleActivity,
        id: 'done_2h',
        date: '2026-12-29',
        movingSec: 7200,
        workKj: 978,
        countsAsQuality: false,
      },
    ],
  });
  assert.ok(
    postRideBudget.rideFuelTip.includes('已完成'),
    `Completed ride must show post-ride recovery tip, got: ${postRideBudget.rideFuelTip}`
  );
  assert.ok(
    !postRideBudget.rideFuelTip.includes('课前 2–3h'),
    `Completed ride must NEVER tell rider pre-ride 2-3h advice, got: ${postRideBudget.rideFuelTip}`
  );

  const preRideBudget = calculateGoalAwareDailyBudget({
    date: '2026-12-29',
    weightKg: 50,
    gender: 'F',
    goal: 'maintain',
    dayActivities: [],
    extraRideKj: 960,
    extraRideMin: 120,
    extraWorkLabel: '已排课表「有氧耐力 2h」',
  });
  assert.ok(preRideBudget.workSource.includes('已排课表「有氧耐力 2h」'));
  assert.ok(preRideBudget.rideFuelTip.includes('骑行中建议'));
}

// 25. GPX Specialty Recommended Courses (incl. 1:1 GPX Terrain Simulation) + Surgical Plan Revisions & Single-Day Quick Tweaks
{
  const gpxFixture: NonNullable<RacePlanInput['gpxProfile']> = {
    routeName: '妙峰山经典爬坡赛',
    pointCount: 240,
    hasElevation: true,
    distanceKm: 21.5,
    elevationGainM: 880,
    elevationLossM: 40,
    minEleM: 120,
    maxEleM: 1000,
    avgClimbGradePct: 5.4,
    maxGradePct: 10.6,
    recommendedRaceType: 'climb',
    terrainArchetype: '长爬坡专项赛道',
    estimatedFinishMin: 68,
    estimatedWorkKj: 780,
    estimatedTss: 92,
    lowCadenceTorqueNeeded: true,
    demandSummary: '20.5km 持续爬坡 + 最大 10.6% 陡段',
    climbs: [
      {
        index: 1,
        startKm: 0.8,
        endKm: 21.3,
        lengthKm: 20.5,
        gainM: 865,
        avgGradePct: 4.2,
        maxGradePct: 10.6,
        endEleM: 1000,
        category: 'HC',
        estMinutes: 64,
        targetPctFtp: 0.92,
        demandLabel: '长坡可持续阈值 + 低踏频扭矩',
      },
    ],
    profilePoints: [
      [0, 120, 0],
      [10, 540, 4.2],
      [21.5, 1000, 5.8],
    ],
  };

  const simW = buildGpxRouteSimulationWorkout(gpxFixture);
  assert.ok(simW.name.includes('GPX 赛道模拟'));
  assert.ok(simW.blocks.length >= 4, 'GPX 1:1 simulation must emit structured %FTP climb blocks');
  assert.ok(simW.duration_seconds >= 2400 && simW.duration_seconds <= 5400);

  const gpxCatalog: Workout[] = [
    repeatFixtureWorkout,
    {
      ...repeatFixtureWorkout,
      id: 'gpx_cat_ss_60',
      name: '甜区长爬坡 3×15m',
      category: 'sweetspot',
      tags: ['sweetspot', 'threshold'],
      duration_seconds: 3600,
      normalized_power_pct: 0.84,
    },
    {
      ...repeatFixtureWorkout,
      id: 'gpx_cat_vo2_55',
      name: '陡坡 VO2 5×4m',
      category: 'vo2max',
      tags: ['vo2max'],
      duration_seconds: 3300,
      normalized_power_pct: 0.88,
    },
    {
      ...repeatFixtureWorkout,
      id: 'gpx_cat_rec_45',
      name: '轻松恢复排酸 45m',
      category: 'recovery',
      tags: ['recovery', 'endurance'],
      duration_seconds: 2700,
      normalized_power_pct: 0.56,
    },
  ];

  const recs = recommendGpxSpecialtyWorkouts({
    gpx: gpxFixture,
    catalog: gpxCatalog,
    audit: audit30d,
  });
  assert.ok(recs.length >= 3, `Expected >=3 GPX specialty recommendations, got ${recs.length}`);
  assert.equal(recs[0].isGpxSimulation, true, 'First recommendation must be 1:1 GPX simulation');
  assert.ok(recs.some((r) => r.workout.id === 'gpx_cat_vo2_55'), 'Steep 10.6% route must recommend VO2 climb course');

  // Generate plan with GPX, then apply surgical AI revisions & single-day quick actions
  const gpxPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '妙峰山经典爬坡赛',
      raceDate: '2027-02-14',
      raceType: 'climb',
      distanceKm: 22,
      elevationM: 880,
      weeklyHours: 8,
      availableDays: [2, 4, 6, 7],
      strengthDays: [3],
      weekendHardRide: false,
      weightKg: 52,
      ftp: 205,
      startDate: '2026-12-28',
      gpxProfile: gpxFixture,
    },
    catalog: gpxCatalog,
    recentActivities: [sampleActivity],
    gender: 'F',
    audit: audit30d,
  });
  assert.ok(
    gpxPlan.days.some((d) => d.stimulusTag === 'gpx_route_sim'),
    'GPX race plan Simulation week must embed the 1:1 GPX route simulation workout'
  );

  const w1Quality = gpxPlan.days.find((d) => d.weekIndex === 1 && d.dayType === 'quality')!;
  const w1Rest = gpxPlan.days.find((d) => d.weekIndex === 1 && d.dayType === 'rest')!;
  assert.ok(w1Quality && w1Rest);

  const revRes = applyPlanRevisionOps({
    plan: gpxPlan,
    ops: [
      { op: 'replace_workout', date: w1Quality.date, targetCategory: 'gpx_sim', focusNote: '提前演练妙峰山坡段' },
      { op: 'swap_day', dateA: w1Quality.date, dateB: w1Rest.date },
    ],
    catalog: gpxCatalog,
    gender: 'F',
  });
  assert.equal(revRes.appliedChanges.length, 2);
  const movedDay = revRes.plan.days.find((d) => d.date === w1Rest.date)!;
  const vacatedDay = revRes.plan.days.find((d) => d.date === w1Quality.date)!;
  assert.equal(movedDay.stimulusTag, 'revised_gpx_sim');
  assert.equal(vacatedDay.dayType, 'rest');
  assert.equal(vacatedDay.nutrition.trainingKj, 0, 'Swapped rest day must recalculate trainingKj to 0');

  const quickDown = applySingleDayQuickAction({
    plan: revRes.plan,
    date: movedDay.date,
    action: 'downgrade_recovery',
    catalog: gpxCatalog,
    gender: 'F',
  });
  const afterDown = quickDown.plan.days.find((d) => d.date === movedDay.date)!;
  assert.equal(afterDown.dayType, 'easy');
  assert.ok((afterDown.workout?.normalized_power_pct || 1) <= 0.65);

  const quickAdd = applySingleDayQuickAction({
    plan: quickDown.plan,
    date: vacatedDay.date,
    action: 'add_easy',
    catalog: gpxCatalog,
    gender: 'F',
  });
  assert.ok(quickAdd.plan.days.find((d) => d.date === vacatedDay.date)!.workout, 'add_easy must attach a workout');

  // Verify ITT route detection ("Liv环南京itt🏆") classifies as solo ITT (lake_endurance), NOT group criterium
  const flatIttTrkpts = Array.from({ length: 180 }, (_, idx) => {
    const lat = 32.06 + idx * 0.0012; // ~24km
    const ele = 25 + Math.sin(idx / 12) * 8;
    return `<trkpt lat="${lat.toFixed(5)}" lon="118.79000"><ele>${ele.toFixed(1)}</ele></trkpt>`;
  }).join('');
  const ittXml = `<?xml version="1.0"?><gpx><trk><name>Liv环南京itt🏆</name><trkseg>${flatIttTrkpts}</trkseg></trk></gpx>`;
  const ittParsed = analyzeGpxRoute(ittXml, { ftp: 210, weightKg: 50, fileName: 'Liv环南京itt.gpx' });
  assert.equal(ittParsed.recommendedRaceType, 'lake_endurance', `ITT must not be misclassified as criterium, got ${ittParsed.recommendedRaceType}`);
  assert.ok(ittParsed.terrainArchetype.includes('个人计时赛'), `Expected ITT archetype, got ${ittParsed.terrainArchetype}`);
  assert.ok(ittParsed.demandSummary.includes('个人计时赛'));

  // 26. User-First AI Custom %FTP Workout Composer + Exact-Duration Recurring Weekday Rule (e.g. Wednesday 3h)
  const aiCustom = sanitizeAiCustomWorkout({
    name: '高山低踏频爬坡｜4×8m @ 90% (68rpm)',
    category: 'threshold',
    blocks: [
      { type: 'Warmup', durationMin: 10, powerLowPct: 50, powerHighPct: 70 },
      { type: 'IntervalsT', repeat: 4, onMin: 8, offMin: 4, onPowerPct: 90, offPowerPct: 56, cadence: 68 },
      { type: 'Cooldown', durationMin: 8, powerLowPct: 60, powerHighPct: 45 },
    ],
  });
  assert.ok(aiCustom, 'sanitizeAiCustomWorkout must compile valid AI block specs');
  assert.equal(aiCustom!.duration_seconds, (10 + 4 * 12 + 8) * 60, 'Custom workout duration must match exact sum of blocks (66m)');
  assert.equal(aiCustom!.source, 'CyclingHub AI');
  assert.equal(aiCustom!.blocks[1].cadence, 68);

  const wedRuleRes = applyPlanRevisionOps({
    plan: gpxPlan,
    ops: [
      {
        op: 'set_weekday_rule',
        weekday: 3,
        durationMin: 180,
        focus: 'climbing',
        label: '周三 3h 合欢山长坡耐力',
      },
      {
        op: 'set_custom_workout',
        date: w1Quality.date,
        workout: {
          name: '定制低踏频爬坡｜4×8m @ 90%',
          category: 'threshold',
          blocks: [
            { type: 'Warmup', durationMin: 10, powerLowPct: 50, powerHighPct: 70 },
            { type: 'IntervalsT', repeat: 4, onMin: 8, offMin: 4, onPowerPct: 90, offPowerPct: 56, cadence: 68 },
            { type: 'Cooldown', durationMin: 8, powerLowPct: 60, powerHighPct: 45 },
          ],
        },
        focusNote: '按用户要求定制低踏频爬坡课',
      },
    ],
    catalog: gpxCatalog,
    gender: 'F',
  });
  const nonTaperWeds = wedRuleRes.plan.days.filter((d) => d.weekday === 3 && d.phase !== 'Taper');
  assert.ok(nonTaperWeds.length >= 4, 'Expected multiple non-taper Wednesdays');
  for (const wed of nonTaperWeds) {
    assert.equal(
      wed.workout?.duration_seconds,
      10800,
      `Every non-taper Wednesday must be EXACTLY 3h (10800s), got ${wed.workout?.duration_seconds}s on ${wed.date}`
    );
    assert.equal(wed.dayType, 'long', '3h Wednesday must be classified as long ride');
    assert.equal(wed.nutrition.longRideRuleApplied, true, '3h Wednesday must trigger >=3h long-ride nutrition formula');
  }
  // Verify weekdayOverrides also survives full plan regeneration!
  const regenWithOverride = generateRacePlan({
    input: wedRuleRes.plan.input,
    catalog: gpxCatalog,
    recentActivities: [sampleActivity],
    gender: 'F',
    audit: audit30d,
  });
  const w1WedAfterRegen = regenWithOverride.days.find((d) => d.weekIndex === 1 && d.weekday === 3)!;
  assert.equal(
    w1WedAfterRegen.workout?.duration_seconds,
    10800,
    `Regenerated plan must preserve Wednesday 3h override, got ${w1WedAfterRegen.workout?.duration_seconds}s`
  );

  // 27. Canonical Repeat-Group Emission + Auto-Healing & Backfill of Dirty Legacy Workout Blocks
  // 27a. sanitizeAiCustomWorkout must NEVER emit raw IntervalsT blocks (breaks WorkoutBarChart)
  assert.equal(
    aiCustom!.blocks.some((b) => b.type === 'IntervalsT'),
    false,
    'sanitizeAiCustomWorkout must compile IntervalsT into canonical groupId SteadyState pairs'
  );
  const aiCustomExpanded = expandBlocks(aiCustom!.blocks);
  assert.equal(
    aiCustomExpanded.reduce((s, b) => s + b.duration, 0),
    aiCustom!.duration_seconds,
    'Expanded canonical blocks must sum exactly to duration_seconds'
  );
  assert.ok(
    aiCustomExpanded.every((b) => Number.isFinite(b.duration) && b.duration > 0),
    'Every expanded block must have finite positive duration'
  );

  // 27b. healWorkoutObject repairs exact production dirty IntervalsT 3h Wednesday workout
  const dirtyProdWorkout: any = {
    id: 'ai_rule_w2_dirty',
    name: '周三长坡耐力｜3h Z2+甜区爬坡',
    description: '已按你的意见将每周周三固定为 3h 长坡有氧耐力',
    category: 'sweetspot',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: ['sweetspot', 'endurance'],
    author: 'CyclingHub AI',
    duration_seconds: 10800,
    normalized_power_pct: 0.73,
    blocks: [
      { type: 'Warmup', duration: 900, powerLow: 0.48, powerHigh: 0.68 },
      { type: 'SteadyState', duration: 3300, power: 0.68, cadence: 88 },
      { type: 'IntervalsT', repeat: 3, onDuration: 1200, offDuration: 600, onPower: 0.84, offPower: 0.62, cadence: 72 },
      { type: 'SteadyState', duration: 600, power: 0.66 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
  // Client-side expandBlocks resilience on raw dirty blocks directly
  const clientExpandedDirty = expandBlocks(dirtyProdWorkout.blocks);
  assert.equal(
    clientExpandedDirty.reduce((s, b) => s + b.duration, 0),
    10800,
    'Client-side expandBlocks must self-heal legacy IntervalsT to exact 10800s without NaN'
  );
  assert.equal(clientExpandedDirty.filter((b) => b.type === 'IntervalsT').length, 0);

  // Server-side healWorkoutObject (store boot migration & API hydration)
  const healedDirty = healWorkoutObject(dirtyProdWorkout);
  assert.equal(healedDirty.healed, true, 'healWorkoutObject must detect & repair dirty IntervalsT workout');
  assert.equal(healedDirty.workout.blocks.some((b) => b.type === 'IntervalsT'), false);
  assert.equal(healedDirty.workout.duration_seconds, 10800);
  assert.equal(
    expandBlocks(healedDirty.workout.blocks).reduce((s, b) => s + b.duration, 0),
    10800
  );
  // Idempotent: healing an already-clean workout returns healed === false
  assert.equal(healWorkoutObject(healedDirty.workout).healed, false, 'healWorkoutObject must be idempotent on clean workouts');

  // 27c. healWorkoutObject backfills completely empty OR truncated (<55%) blocks
  const emptyBlocksWorkout: any = {
    ...dirtyProdWorkout,
    id: 'ai_empty_3h',
    blocks: [],
  };
  const backfilledEmpty = healWorkoutObject(emptyBlocksWorkout);
  assert.equal(backfilledEmpty.healed, true, 'Empty non-lazy workout must be backfilled');
  assert.equal(backfilledEmpty.workout.duration_seconds, 10800);
  assert.ok(backfilledEmpty.workout.blocks.length >= 4, 'Backfilled 3h climbing workout must have rich structured blocks');
  assert.equal(
    expandBlocks(backfilledEmpty.workout.blocks).reduce((s, b) => s + b.duration, 0),
    10800
  );

  const truncatedBlocksWorkout: any = {
    ...dirtyProdWorkout,
    id: 'ai_truncated_3h',
    blocks: [
      { type: 'Warmup', duration: 900, powerLow: 0.48, powerHigh: 0.68 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.45 },
    ],
  };
  const backfilledTrunc = healWorkoutObject(truncatedBlocksWorkout);
  assert.equal(backfilledTrunc.healed, true, 'Truncated (<55%) workout blocks must be backfilled');
  assert.equal(backfilledTrunc.workout.duration_seconds, 10800);
}

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('✅ ALL 27 TRAINING SCIENCE, FIT V2 ENCODER, GPX PHYSICS, CALENDAR ENGINE, PERSONALIZED COACH & ANALYTICS ASSERTIONS PASSED!');
