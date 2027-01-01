/**
 * CLI Runner for CyclingHub AI Coach Full-Surface Benchmark Evaluator.
 *
 * Usage:
 *   npm run eval:coach                 # Live E2E + StepFun LLM-as-a-Judge across all 17 cases (7 surfaces)
 *   npm run eval:coach -- --fast       # Instant deterministic/architectural hard-checks (<2s, $0 LLM)
 *   npm run eval:coach -- --surface=2  # Filter by surface prefix (e.g. 1..7)
 *   npm run eval:coach -- --save-baseline  # Save current run as reports/baseline.json for future delta tracking
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getServerConfig } from '../config/env.ts';
import { COACH_EVAL_CASES, type CoachEvalCase, type CoachSurfaceId } from './cases.ts';
import {
  computeHardScore,
  formatEvalMarkdownReport,
  runLlmCoachJudge,
  type EvaluatedCaseReport,
  type EvalSuiteReport,
} from './judge.ts';
import { summarizeCoachFeedbackFlywheel } from '../services/coachFeedbackFlywheel.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const reportsDir = path.join(__dirname, 'reports');

function parseArgs(argv: string[]) {
  const fast = argv.includes('--fast');
  const saveBaseline = argv.includes('--save-baseline');
  const surfaceArg = argv.find((a) => a.startsWith('--surface='))?.split('=')[1]?.trim() || '';
  const caseArg = argv.find((a) => a.startsWith('--case='))?.split('=')[1]?.trim() || '';
  const concurrency = Math.max(
    1,
    Math.min(
      6,
      Number(argv.find((a) => a.startsWith('--concurrency='))?.split('=')[1] || 3)
    )
  );
  return { fast, saveBaseline, surfaceArg, caseArg, concurrency };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

async function evaluateSingleCase(c: CoachEvalCase, liveLlm: boolean): Promise<EvaluatedCaseReport> {
  const t0 = Date.now();
  const artifact = await c.run({ liveLlm });
  const hardScore = computeHardScore(artifact);
  const judgeDetail = liveLlm && !artifact.skipLlmJudge ? await runLlmCoachJudge(c, artifact) : null;
  const judgeScore = judgeDetail ? judgeDetail.total : null;
  const combinedScore =
    judgeScore !== null ? Math.round(hardScore * 0.55 + judgeScore * 0.45) : hardScore;

  const failedChecks = artifact.hardChecks
    .filter((chk) => !chk.passed)
    .map((chk) => ({ id: chk.id, label: chk.label, detail: chk.detail }));
  const passedChecksCount = artifact.hardChecks.filter((chk) => chk.passed).length;

  const durationMs = Date.now() - t0;
  const icon = combinedScore >= 85 ? '🟢' : combinedScore >= 65 ? '🟡' : '🔴';
  console.log(
    `${icon} [${c.id}] ${c.title}\n   └─ 综合 ${combinedScore}分 (硬指标 ${hardScore} [${passedChecksCount}/${artifact.hardChecks.length}] | 盲评 ${judgeScore ?? '—'}) · ${(durationMs / 1000).toFixed(1)}s`
  );
  if (failedChecks.length > 0) {
    for (const f of failedChecks) {
      console.log(`      ❌ ${f.label} -> ${f.detail.slice(0, 110)}`);
    }
  }
  if (judgeDetail?.critique) {
    console.log(`      🧑‍⚖️ 裁判: ${judgeDetail.critique}`);
  }

  return {
    caseId: c.id,
    surface: c.surface,
    surfaceLabel: c.surfaceLabel,
    title: c.title,
    hardScore,
    judgeScore,
    combinedScore,
    coachReplyText: artifact.coachReplyText,
    failedChecks,
    passedChecksCount,
    totalChecksCount: artifact.hardChecks.length,
    judgeDetail,
    durationMs,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = getServerConfig();
  const liveLlm = !args.fast && Boolean(cfg.stepfunApiKey);

  let selected = [...COACH_EVAL_CASES];
  if (args.surfaceArg) {
    selected = selected.filter(
      (c) => c.surface.startsWith(args.surfaceArg) || c.id.toLowerCase().includes(args.surfaceArg.toLowerCase())
    );
  }
  if (args.caseArg) {
    selected = selected.filter((c) => c.id.toLowerCase().includes(args.caseArg.toLowerCase()));
  }

  if (selected.length === 0) {
    console.error('No matching eval cases found.');
    process.exit(1);
  }

  console.log('========================================================================');
  console.log(
    `🚴 CyclingHub AI 私教全入口基准评估器 | Cases: ${selected.length} | Mode: ${
      liveLlm ? `LIVE (${cfg.stepfunModel})` : 'FAST (Deterministic Only)'
    }`
  );
  console.log('========================================================================\n');

  const evaluated = await mapWithConcurrency(selected, liveLlm ? args.concurrency : 6, (c) =>
    evaluateSingleCase(c, liveLlm)
  );

  // Aggregate by surface
  const surfaceOrder: CoachSurfaceId[] = [
    '1_opening_hook',
    '2_daily_chat',
    '3_ride_review',
    '4_nutrition',
    '5_today_adjust',
    '6_plan_intake',
    '7_plan_revise_and_global_memory',
    '8_workout_generation',
  ];

  const surfaceSummaries = surfaceOrder
    .map((sid) => {
      const items = evaluated.filter((x) => x.surface === sid);
      if (items.length === 0) return null;
      const hardAvg = Math.round(items.reduce((s, x) => s + x.hardScore, 0) / items.length);
      const judged = items.filter((x) => x.judgeScore !== null);
      const judgeAvg =
        judged.length > 0
          ? Math.round(judged.reduce((s, x) => s + (x.judgeScore || 0), 0) / judged.length)
          : null;
      const combAvg = Math.round(items.reduce((s, x) => s + x.combinedScore, 0) / items.length);
      return {
        surface: sid,
        surfaceLabel: items[0].surfaceLabel,
        caseCount: items.length,
        hardScore: hardAvg,
        judgeScore: judgeAvg,
        combinedScore: combAvg,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const overallHardScore = Math.round(evaluated.reduce((s, x) => s + x.hardScore, 0) / evaluated.length);
  const judgedAll = evaluated.filter((x) => x.judgeScore !== null);
  const overallJudgeScore =
    judgedAll.length > 0
      ? Math.round(judgedAll.reduce((s, x) => s + (x.judgeScore || 0), 0) / judgedAll.length)
      : null;
  const overallScore = Math.round(evaluated.reduce((s, x) => s + x.combinedScore, 0) / evaluated.length);

  const report: EvalSuiteReport = {
    generatedAt: new Date().toISOString(),
    mode: liveLlm ? 'live' : 'fast',
    overallScore,
    overallHardScore,
    overallJudgeScore,
    surfaceSummaries,
    cases: evaluated,
  };

  fs.mkdirSync(reportsDir, { recursive: true });
  const baselineJsonPath = path.join(reportsDir, 'baseline.json');
  const latestJsonPath = path.join(reportsDir, 'latest.json');
  const latestMdPath = path.join(reportsDir, 'latest.md');

  let prevBaseline: EvalSuiteReport | null = null;
  if (fs.existsSync(baselineJsonPath)) {
    try {
      prevBaseline = JSON.parse(fs.readFileSync(baselineJsonPath, 'utf-8')) as EvalSuiteReport;
    } catch {
      prevBaseline = null;
    }
  }

  fs.writeFileSync(latestJsonPath, JSON.stringify(report, null, 2), 'utf-8');
  if (args.saveBaseline || !fs.existsSync(baselineJsonPath)) {
    fs.writeFileSync(baselineJsonPath, JSON.stringify(report, null, 2), 'utf-8');
    if (args.saveBaseline) prevBaseline = null;
  }

  const md = formatEvalMarkdownReport(report, prevBaseline);
  fs.writeFileSync(latestMdPath, md, 'utf-8');
  if (args.saveBaseline || !fs.existsSync(path.join(reportsDir, 'baseline.md'))) {
    fs.writeFileSync(path.join(reportsDir, 'baseline.md'), md, 'utf-8');
  }

  console.log('\n========================================================================');
  console.log(
    `📊 汇总得分: 综合 ${overallScore}/100 | 硬指标 ${overallHardScore}/100 | 盲评 ${overallJudgeScore ?? '—'}/100`
  );
  console.log('------------------------------------------------------------------------');
  for (const s of surfaceSummaries) {
    const prev = prevBaseline?.surfaceSummaries.find((x) => x.surface === s.surface);
    const diff = prev ? ` (vs 基线 ${s.combinedScore >= prev.combinedScore ? '+' : ''}${s.combinedScore - prev.combinedScore})` : '';
    console.log(
      `  ${s.surfaceLabel.padEnd(20, ' ')} -> 综合 ${String(s.combinedScore).padStart(3, ' ')}分 (硬 ${String(
        s.hardScore
      ).padStart(3, ' ')} | 盲 ${s.judgeScore !== null ? String(s.judgeScore).padStart(3, ' ') : ' — '})${diff}`
    );
  }
  console.log('------------------------------------------------------------------------');
  const flywheel = summarizeCoachFeedbackFlywheel();
  if (flywheel.totalCaptured > 0) {
    console.log(
      `🔄 线上隐式负反馈捕获池: 共 ${flywheel.totalCaptured} 条 (排课撤回 ${flywheel.bySignalKind.calendar_receipt_undo} | 日历快删/改期 ${flywheel.bySignalKind.calendar_rapid_delete_or_move} | 记餐撤回 ${flywheel.bySignalKind.meal_or_supplement_undo} | 言语反驳纠错 ${flywheel.bySignalKind.verbal_pushback_or_retraction})`
    );
    console.log('------------------------------------------------------------------------');
  }
  console.log(`📁 详细报告已写入: ${latestMdPath}`);
  console.log('========================================================================');
}

main().catch((err) => {
  console.error('Coach Eval failed:', err);
  process.exit(1);
});
