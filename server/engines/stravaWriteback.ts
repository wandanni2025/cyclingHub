/**
 * Riduck-style Strava Activity Description renderer & idempotent non-overwriting merger.
 *
 * Solves Riduck's #1 user pain point ("auto-writeback overwrote my own ride notes"):
 * - Wraps CyclingHub output in explicit marker boundaries.
 * - Replaces ONLY inside the marker block on re-runs; never mutates user text outside markers.
 * - Computes SHA-256 payloadHash to guarantee webhook idempotency & eliminate update loops.
 * - Detects if user manually deleted the marker block after a prior write (opt-out respected).
 */
import crypto from 'node:crypto';
import type { ActivityRecord, StravaWritebackSettings } from '../../src/types.ts';

export const MARKER_START = '─── CyclingHub 骑行报告 ───';
export const MARKER_END = '───────────────────────────';

function fmtDur(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m}m${s}s` : `${m}m`;
}

const STIMULUS_LABELS: Record<ActivityRecord['stimulusClass'], string> = {
  recovery: '主动恢复（Z1 轻松排酸）',
  endurance: '有氧耐力打底（Z2）',
  tempo_threshold: '阈值/节奏质量刺激',
  vo2_climb: 'VO2max / 爬坡高强度刺激',
  race_stochastic: '比赛/拉扯高频变动刺激',
  mixed_quality: '长距离混合质量刺激',
};

export function renderRiduckBlock(
  activity: ActivityRecord,
  settings: StravaWritebackSettings,
  options?: { shareSlug?: string; aiOneLiner?: string }
): { blockText: string; payloadHash: string } {
  const lines: string[] = [MARKER_START];

  lines.push(
    `⚡ NP ${Math.round(activity.npWatts)}W · IF ${activity.intensityFactor.toFixed(2)} · TSS ${Math.round(activity.tss)} · 做功 ${activity.workKj.toLocaleString()} kJ`
  );

  // Continuous-window CP peaks (strictly only durations actually covered)
  const peakParts: string[] = [];
  for (const [sec, label] of [
    ['5', '5s'],
    ['60', '1m'],
    ['300', '5m'],
    ['1200', '20m'],
  ] as const) {
    const hit = activity.cpWindows?.[sec];
    if (hit && hit.watts > 0) peakParts.push(`${label} ${Math.round(hit.watts)}W`);
  }
  if (peakParts.length > 0) {
    lines.push(`🔥 连续峰值: ${peakParts.join(' | ')}`);
  }

  // Outdoor work-blocks summary
  if (activity.workBlocks && activity.workBlocks.length > 0) {
    const top = activity.workBlocks.slice(0, settings.template === 'detailed' ? 4 : 2);
    const blockStr = top
      .map((b) => `${fmtDur(b.durationSec)}@${b.pctFtp ? `${Math.round(b.pctFtp)}%` : `${Math.round(b.avgWatts)}W`}(${b.kind})`)
      .join(' · ');
    lines.push(`⛰ 真实做功块: ${blockStr}`);
  }

  if (settings.template === 'detailed') {
    const decoup =
      activity.decouplingPct !== null && activity.decouplingPct !== undefined
        ? ` · 功率心率解耦 ${activity.decouplingPct}%`
        : '';
    lines.push(
      `🧭 刺激判定: ${STIMULUS_LABELS[activity.stimulusClass]}${decoup}${activity.countsAsQuality ? '（计入本周质量刺激，注意恢复）' : ''}`
    );
    if (options?.aiOneLiner) {
      lines.push(`🤖 AI 教练点评: ${options.aiOneLiner.trim()}`);
    }
  } else {
    lines.push(`🧭 ${STIMULUS_LABELS[activity.stimulusClass]}`);
  }

  if (settings.includeSignature) {
    const linkPart = settings.includeShareLink
      ? ` → cyclinghub.cn/r/${options?.shareSlug || activity.id.slice(0, 8)}`
      : '';
    lines.push(`📊 六边形能力图 & 功率课表 by CyclingHub${linkPart}`);
  }

  lines.push(MARKER_END);

  const blockText = lines.join('\n');
  const payloadHash = crypto.createHash('sha256').update(blockText).digest('hex').slice(0, 16);
  return { blockText, payloadHash };
}

export interface MergeWritebackResult {
  mergedDescription: string;
  changed: boolean;
  skippedReason?: 'idempotent_same_hash' | 'user_removed_block';
  payloadHash: string;
}

/**
 * Safely merge rendered CyclingHub block into the latest live Strava description.
 * NEVER overwrites or modifies user's custom notes outside MARKER_START..MARKER_END.
 */
export function mergeStravaDescription(params: {
  existingDescription: string | null | undefined;
  blockText: string;
  payloadHash: string;
  position: 'append' | 'prepend';
  previouslyWrittenHash?: string | null;
  forceRewrite?: boolean;
}): MergeWritebackResult {
  const existing = (params.existingDescription || '').trim();
  const startIdx = existing.indexOf(MARKER_START);
  const endIdx = startIdx >= 0 ? existing.indexOf(MARKER_END, startIdx) : -1;
  const hasMarker = startIdx >= 0 && endIdx > startIdx;

  // Idempotent guard: already wrote this exact version and marker is still present
  if (hasMarker && params.previouslyWrittenHash === params.payloadHash && !params.forceRewrite) {
    return {
      mergedDescription: existing,
      changed: false,
      skippedReason: 'idempotent_same_hash',
      payloadHash: params.payloadHash,
    };
  }

  // Respect user opt-out: if we previously wrote to this activity and user deleted our block
  if (!hasMarker && params.previouslyWrittenHash && !params.forceRewrite) {
    return {
      mergedDescription: existing,
      changed: false,
      skippedReason: 'user_removed_block',
      payloadHash: params.payloadHash,
    };
  }

  let merged: string;
  if (hasMarker) {
    const before = existing.slice(0, startIdx).trimEnd();
    const after = existing.slice(endIdx + MARKER_END.length).trimStart();
    merged = [before, params.blockText, after].filter(Boolean).join('\n\n');
  } else if (!existing) {
    merged = params.blockText;
  } else if (params.position === 'prepend') {
    merged = `${params.blockText}\n\n${existing}`;
  } else {
    merged = `${existing}\n\n${params.blockText}`;
  }

  return {
    mergedDescription: merged,
    changed: merged !== existing,
    payloadHash: params.payloadHash,
  };
}
