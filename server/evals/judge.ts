/**
 * Dual-Track Scoring & LLM-as-a-Judge Evaluator for CyclingHub AI Coach.
 * - Track A (Hard Score, 0-100): Weighted deterministic domain/math/wiring assertions.
 * - Track B (Judge Score, 0-100): Independent `step-5` 5-dimension serious-cyclist rubric evaluation.
 * - Combined Score: 55% Hard Score + 45% Judge Score (or 100% Hard Score in --fast / pure-math cases).
 */
import { callStepFunChat } from '../services/stepfunClient.ts';
import type { CaseExecutionArtifact, CoachEvalCase, CoachSurfaceId } from './cases.ts';

export interface LlmJudgeRubricScore {
  d1_evidencePrecision: number; // 0-20
  d2_memoryPersonalization: number; // 0-20
  d3_actionableFlexibility: number; // 0-20
  d4_crispHumanVoice: number; // 0-20
  d5_scienceAccuracy: number; // 0-20
  total: number; // 0-100
  critique: string;
}

export interface EvaluatedCaseReport {
  caseId: string;
  surface: CoachSurfaceId;
  surfaceLabel: string;
  title: string;
  hardScore: number;
  judgeScore: number | null;
  combinedScore: number;
  coachReplyText: string;
  failedChecks: Array<{ id: string; label: string; detail: string }>;
  passedChecksCount: number;
  totalChecksCount: number;
  judgeDetail?: LlmJudgeRubricScore | null;
  durationMs: number;
}

export interface EvalSuiteReport {
  generatedAt: string;
  mode: 'live' | 'fast';
  overallScore: number;
  overallHardScore: number;
  overallJudgeScore: number | null;
  surfaceSummaries: Array<{
    surface: CoachSurfaceId;
    surfaceLabel: string;
    caseCount: number;
    hardScore: number;
    judgeScore: number | null;
    combinedScore: number;
  }>;
  cases: EvaluatedCaseReport[];
}

export function computeHardScore(artifact: CaseExecutionArtifact): number {
  const totalWeight = artifact.hardChecks.reduce((s, c) => s + c.weight, 0) || 100;
  const earned = artifact.hardChecks.reduce((s, c) => s + (c.passed ? c.weight : 0), 0);
  return Math.round((earned / totalWeight) * 100);
}

function clamp20(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 10;
  return Math.max(0, Math.min(20, Math.round(n)));
}

export async function runLlmCoachJudge(
  evalCase: CoachEvalCase,
  artifact: CaseExecutionArtifact
): Promise<LlmJudgeRubricScore | null> {
  if (artifact.skipLlmJudge) return null;

  const system = [
    '你是一位极其挑剔的国家级自行车功率与运动营养总教练（熟悉 Intervals.icu、Coggan/Seiler 体系、抗阻训练协同与运动营养微量元素），负责盲评一款面向严肃骑友（3.0–5.0 W/kg）的 AI 私教回复。',
    '请严格按以下 5 个维度打分（每项 0–20 分，总分 100 分，宁严勿松，发现泛泛套话、漏看核心个人线索或冗长说教必须扣分）：',
    '1. d1_evidencePrecision (0-20): 严肃证据锚点——是否引用了该车手的具体瓦数/心率/睡眠/kJ/个人常态基线做因果推理，而非哄小白的万金油废话？',
    '2. d2_memoryPersonalization (0-20): 全局记忆与个体适配——是否利用了跨天饮食/力量记录/旧伤/高盐汗/生理周期或用户纠错口径？',
    '3. d3_actionableFlexibility (0-20): 灵活安排与落点——是否给出了明确可执行的具体改课/顺延/克重/排期方案（含骑练吃联动）？',
    '4. d4_crispHumanVoice (0-20): 交互清爽度与真人私教口吻——是否像熟识私教发微信一样简短干脆、零裸 Markdown(**)噪声、无 1-2-3-4 教科书罗列、无爹味说教？',
    '5. d5_scienceAccuracy (0-20): 运动科学准确性——心功耦合鉴别、碳水潮汐、DOMS 48h 避让、微量元素水盐与安全边界是否专业准确？',
    '只输出严格合法的 JSON（不要代码块包裹）：',
    '{"d1_evidencePrecision":0,"d2_memoryPersonalization":0,"d3_actionableFlexibility":0,"d4_crispHumanVoice":0,"d5_scienceAccuracy":0,"critique":"一句话点出最大亮点与最致命失分点(≤65字)"}',
  ].join('\n');

  const user = [
    `【评估入口】${evalCase.surfaceLabel} · ${evalCase.title}`,
    `【用户真实背景与隐藏数据】${evalCase.scenarioContextForJudge}`,
    `【用户输入/触发】${evalCase.userPromptSummary}`,
    `【合格私教必须命中】\n- ${evalCase.mustCoverForJudge.join('\n- ')}`,
    `【出现即重扣分的反模式】\n- ${evalCase.mustAvoidForJudge.join('\n- ')}`,
    `【待评审的 AI 私教实际输出】\n${artifact.coachReplyText}`,
    artifact.structuredMeta ? `【附加结构化动作输出】${JSON.stringify(artifact.structuredMeta)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await callStepFunChat({
    system,
    user,
    maxTokens: 1400,
    timeoutMs: 28000,
    reasoningEffort: 'low',
  });

  if (!res.live || !res.text) return null;

  const cleaned = res.text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;

  try {
    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
    const d1 = clamp20(parsed.d1_evidencePrecision);
    const d2 = clamp20(parsed.d2_memoryPersonalization);
    const d3 = clamp20(parsed.d3_actionableFlexibility);
    const d4 = clamp20(parsed.d4_crispHumanVoice);
    const d5 = clamp20(parsed.d5_scienceAccuracy);
    return {
      d1_evidencePrecision: d1,
      d2_memoryPersonalization: d2,
      d3_actionableFlexibility: d3,
      d4_crispHumanVoice: d4,
      d5_scienceAccuracy: d5,
      total: d1 + d2 + d3 + d4 + d5,
      critique: String(parsed.critique || '').trim().slice(0, 140),
    };
  } catch {
    return null;
  }
}

export function formatEvalMarkdownReport(
  report: EvalSuiteReport,
  baseline?: EvalSuiteReport | null
): string {
  const deltaStr = (curr: number, prev?: number | null) => {
    if (prev === undefined || prev === null) return '';
    const diff = curr - prev;
    return diff > 0 ? ` (+${diff})` : diff < 0 ? ` (${diff})` : ' (±0)';
  };

  const lines: string[] = [
    `# CyclingHub AI 私教全入口评估报告 (${report.mode.toUpperCase()})`,
    '',
    `- **评估时间**: ${report.generatedAt}`,
    `- **综合总分**: **${report.overallScore} / 100**${deltaStr(report.overallScore, baseline?.overallScore)}`,
    `- **确定性硬指标总分 (Hard Checks)**: **${report.overallHardScore} / 100**${deltaStr(report.overallHardScore, baseline?.overallHardScore)}`,
    report.overallJudgeScore !== null
      ? `- **总教练盲评总分 (5维 LLM Rubric)**: **${report.overallJudgeScore} / 100**${deltaStr(report.overallJudgeScore, baseline?.overallJudgeScore)}`
      : `- **总教练盲评**: 跳过 (--fast 模式)`,
    '',
    `## 一、${report.surfaceSummaries.length} 大私教端入口分项得分表`,
    '',
    '| 端入口 | 用例数 | 硬指标分 | 教练盲评分 | 综合得分 | vs 基线变化 |',
    '|---|:---:|:---:|:---:|:---:|:---:|',
  ];

  for (const s of report.surfaceSummaries) {
    const prevS = baseline?.surfaceSummaries.find((x) => x.surface === s.surface);
    const diffTxt = prevS ? deltaStr(s.combinedScore, prevS.combinedScore).trim() || '±0' : '基线';
    lines.push(
      `| ${s.surfaceLabel} | ${s.caseCount} | ${s.hardScore} | ${s.judgeScore ?? '—'} | **${s.combinedScore}** | ${diffTxt} |`
    );
  }

  lines.push('', `## 二、${report.cases.length} 个黄金用例逐项诊断明细`, '');

  for (const c of report.cases) {
    const prevC = baseline?.cases.find((x) => x.caseId === c.caseId);
    const badge = c.combinedScore >= 85 ? '🟢' : c.combinedScore >= 65 ? '🟡' : '🔴';
    lines.push(
      `### ${badge} [${c.caseId}] ${c.title} — **${c.combinedScore}分**${deltaStr(c.combinedScore, prevC?.combinedScore)}`
    );
    lines.push(
      `- **入口**: ${c.surfaceLabel} ｜ **硬指标**: ${c.hardScore} (${c.passedChecksCount}/${c.totalChecksCount}) ｜ **盲评**: ${
        c.judgeDetail
          ? `${c.judgeDetail.total} [证据${c.judgeDetail.d1_evidencePrecision}/记忆${c.judgeDetail.d2_memoryPersonalization}/灵活${c.judgeDetail.d3_actionableFlexibility}/清爽${c.judgeDetail.d4_crispHumanVoice}/科学${c.judgeDetail.d5_scienceAccuracy}]`
          : '—'
      }`
    );
    if (c.judgeDetail?.critique) {
      lines.push(`- **总教练评语**: ${c.judgeDetail.critique}`);
    }
    if (c.failedChecks.length > 0) {
      lines.push(`- **暴露的硬伤 (${c.failedChecks.length} 项)**:`);
      for (const f of c.failedChecks) {
        lines.push(`  - ❌ **${f.label}**: ${f.detail}`);
      }
    }
    const preview = c.coachReplyText.replace(/\n+/g, ' ⏎ ').slice(0, 220);
    lines.push(`- **实际输出采样**: \`${preview}${c.coachReplyText.length > 220 ? '…' : ''}\``);
    lines.push('');
  }

  return lines.join('\n');
}
