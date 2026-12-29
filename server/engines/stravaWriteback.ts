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

export const DEFAULT_CUSTOM_WRITEBACK_TEMPLATE = [
  '🚴 {distance} · {duration} · 爬升 {elevation}',
  '⚡ NP {np}（均功 {avg_watts}）· IF {if} · TSS {tss}',
  '🔥 连续峰值: {peaks}',
  '⛰ 核心分段: {blocks}',
  '🍚 消耗 {kj}（约 {rice}）· 心率 {avg_hr}',
].join('\n');

/**
 * Extracts the rider's own handwritten Strava description by stripping out any existing
 * CyclingHub report block (MARKER_START..MARKER_END), preserving text before and after.
 */
export function extractUserHandwrittenNote(rawDescription: string | null | undefined): {
  userNote: string;
  hasCyclingHubBlock: boolean;
} {
  const raw = (rawDescription || '').trim();
  if (!raw) return { userNote: '', hasCyclingHubBlock: false };
  const startIdx = raw.indexOf(MARKER_START);
  const endIdx = startIdx >= 0 ? raw.indexOf(MARKER_END, startIdx) : -1;
  if (startIdx < 0 || endIdx <= startIdx) {
    return { userNote: raw, hasCyclingHubBlock: false };
  }
  const before = raw.slice(0, startIdx).trimEnd();
  const after = raw.slice(endIdx + MARKER_END.length).trimStart();
  const userNote = [before, after].filter(Boolean).join('\n\n').trim();
  return { userNote, hasCyclingHubBlock: true };
}

function fmtDur(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h${m > 0 ? `${m}m` : ''}`;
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

function renderCustomTemplateLines(
  rawTemplate: string | undefined,
  activity: ActivityRecord,
  peakParts: string[],
  options?: { aiOneLiner?: string }
): string[] {
  const tpl = (rawTemplate && rawTemplate.trim() ? rawTemplate : DEFAULT_CUSTOM_WRITEBACK_TEMPLATE)
    .slice(0, 800);
  const hasPower = activity.npWatts > 0;
  const cpVal = (sec: string) => {
    const h = activity.cpWindows?.[sec];
    return h && h.watts > 0 ? `${Math.round(h.watts)}W` : '';
  };
  const blocksInline =
    activity.workBlocks && activity.workBlocks.length > 0
      ? activity.workBlocks
          .slice(0, 3)
          .map(
            (b) =>
              `${fmtDur(b.durationSec)}@${
                b.pctFtp ? `${Math.round(b.pctFtp)}%` : `${Math.round(b.avgWatts)}W`
              }(${b.kind})`
          )
          .join(' · ')
      : '';
  const blocksList =
    activity.workBlocks && activity.workBlocks.length > 0
      ? activity.workBlocks
          .slice(0, 4)
          .map((b) => {
            const elev = b.elevationGainM && b.elevationGainM >= 15 ? ` +${Math.round(b.elevationGainM)}m` : '';
            const late = b.placement === 'late' ? ' · 后程保持' : '';
            return `  • ${b.kind} ${fmtDur(b.durationSec)} @ ${
              b.pctFtp ? `${Math.round(b.pctFtp)}% FTP` : `${Math.round(b.avgWatts)}W`
            }${elev}${late}`;
          })
          .join('\n')
      : '';

  const tokenMap: Record<string, string> = {
    distance: `${activity.distanceKm} km`,
    距离: `${activity.distanceKm} km`,
    duration: fmtDur(activity.movingSec),
    时长: fmtDur(activity.movingSec),
    elevation: `+${activity.elevationM}m`,
    爬升: `+${activity.elevationM}m`,
    date: activity.date,
    日期: activity.date,
    name: activity.name,
    标题: activity.name,
    np: hasPower ? `${Math.round(activity.npWatts)}W` : '',
    avg_watts:
      activity.avgWatts > 0
        ? `${Math.round(activity.avgWatts)}W`
        : hasPower
          ? `${Math.round(activity.npWatts)}W`
          : '',
    均功:
      activity.avgWatts > 0
        ? `${Math.round(activity.avgWatts)}W`
        : hasPower
          ? `${Math.round(activity.npWatts)}W`
          : '',
    if: hasPower ? activity.intensityFactor.toFixed(2) : '',
    tss: hasPower || activity.tss > 0 ? String(Math.round(activity.tss)) : '',
    kj: activity.workKj > 0 ? `${activity.workKj.toLocaleString()} kJ` : '',
    做功: activity.workKj > 0 ? `${activity.workKj.toLocaleString()} kJ` : '',
    rice:
      activity.workKj > 0
        ? `${Math.max(1, Math.round(activity.workKj / 240))} 碗米饭`
        : '',
    米饭:
      activity.workKj > 0
        ? `${Math.max(1, Math.round(activity.workKj / 240))} 碗米饭`
        : '',
    avg_hr: activity.avgHr && activity.avgHr > 0 ? `${Math.round(activity.avgHr)} bpm` : '',
    心率: activity.avgHr && activity.avgHr > 0 ? `${Math.round(activity.avgHr)} bpm` : '',
    decoupling:
      activity.decouplingPct !== null && activity.decouplingPct !== undefined
        ? `${activity.decouplingPct}%`
        : '',
    解耦:
      activity.decouplingPct !== null && activity.decouplingPct !== undefined
        ? `${activity.decouplingPct}%`
        : '',
    peaks: peakParts.join(' | '),
    连续峰值: peakParts.join(' | '),
    cp5s: cpVal('5'),
    cp1m: cpVal('60'),
    cp5m: cpVal('300'),
    cp20m: cpVal('1200'),
    cp60m: cpVal('3600'),
    blocks: blocksInline,
    分段: blocksInline,
    blocks_list: blocksList,
    分段列表: blocksList,
    stimulus: STIMULUS_LABELS[activity.stimulusClass] || '有氧耐力打底（Z2）',
    刺激: STIMULUS_LABELS[activity.stimulusClass] || '有氧耐力打底（Z2）',
    ai_comment: options?.aiOneLiner?.trim() || '',
    ai点评: options?.aiOneLiner?.trim() || '',
  };

  const TOKEN_RE = /\{([a-z0-9_\u4e00-\u9fa5]+)\}/gi;
  const outLines: string[] = [];

  for (const rawLine of tpl.split(/\r?\n/).slice(0, 16)) {
    if (!rawLine.trim()) continue;
    // Do not duplicate boundary markers if user pasted them into custom template
    if (rawLine.includes(MARKER_START) || rawLine.includes(MARKER_END)) continue;

    // Split line by `·` clauses (with or without surrounding spaces, e.g. `）· 心率 {avg_hr}`)
    // so a missing optional metric drops cleanly without leaving dangling labels.
    const clauses = rawLine.split(/\s*·\s*/);
    const keptClauses: string[] = [];
    let lineHadAnyToken = false;
    let lineHadNonEmptyToken = false;

    for (const clause of clauses) {
      let clauseTokens = 0;
      let clauseNonEmpty = 0;
      let rendered = clause.replace(TOKEN_RE, (full, rawKey: string) => {
        const key = rawKey.toLowerCase();
        if (!(key in tokenMap)) return full;
        clauseTokens++;
        lineHadAnyToken = true;
        const val = tokenMap[key];
        if (val) {
          clauseNonEmpty++;
          lineHadNonEmptyToken = true;
        }
        return val;
      });
      // Strip parenthetical sub-notes whose inner token resolved empty, e.g. `（均功 ）` or `(约 )`
      rendered = rendered
        .replace(/[（(][^）()]*?(?:均功|约|IF|HR|心率|解耦)\s*[）)]/gi, (m) =>
          /\d/.test(m) ? m : ''
        )
        .replace(/\(\s*\)|（\s*）/g, '')
        .trim();

      if (clauseTokens > 0 && clauseNonEmpty === 0) {
        // Entire clause's variable(s) are unavailable on this ride -> drop this clause
        continue;
      }
      if (rendered) keptClauses.push(rendered);
    }

    if (lineHadAnyToken && !lineHadNonEmptyToken) continue;
    const joined = keptClauses.join(' · ').trim();
    if (joined) outLines.push(joined);
  }

  return outLines;
}

export function renderRiduckBlock(
  activity: ActivityRecord,
  settings: StravaWritebackSettings,
  options?: { shareSlug?: string; aiOneLiner?: string }
): { blockText: string; payloadHash: string } {
  const lines: string[] = [MARKER_START];
  const hasPower = activity.npWatts > 0;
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

  if (settings.template === 'custom') {
    const customLines = renderCustomTemplateLines(
      settings.customTemplate,
      activity,
      peakParts,
      options
    );
    if (customLines.length > 0) {
      lines.push(...customLines);
    } else {
      lines.push(`🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · 爬升 +${activity.elevationM}m`);
    }
  } else if (settings.template === 'climb_blocks') {
    lines.push(
      `⛰ ${activity.distanceKm} km · 爬升 +${activity.elevationM}m · ${fmtDur(activity.movingSec)}${hasPower ? ` · NP ${Math.round(activity.npWatts)}W (IF ${activity.intensityFactor.toFixed(2)})` : ''}`
    );
    const climbPeaks = ['300', '1200']
      .map((sec) => {
        const hit = activity.cpWindows?.[sec];
        return hit && hit.watts > 0 ? `${sec === '300' ? '5m' : '20m'} ${Math.round(hit.watts)}W` : null;
      })
      .filter(Boolean);
    if (climbPeaks.length > 0) {
      lines.push(`🔥 持续输出峰值: ${climbPeaks.join(' | ')} · 累计做功 ${activity.workKj.toLocaleString()} kJ`);
    }
    if (activity.workBlocks && activity.workBlocks.length > 0) {
      lines.push(`📍 核心做功分段（共 ${activity.workBlocks.length} 段）:`);
      for (const b of activity.workBlocks.slice(0, 4)) {
        const elev = b.elevationGainM && b.elevationGainM >= 15 ? ` +${Math.round(b.elevationGainM)}m` : '';
        const late = b.placement === 'late' ? ' · 后程保持' : '';
        lines.push(
          `  • ${b.kind} ${fmtDur(b.durationSec)} @ ${b.pctFtp ? `${Math.round(b.pctFtp)}% FTP` : `${Math.round(b.avgWatts)}W`}${elev}${late}`
        );
      }
    } else {
      lines.push(`🧭 ${STIMULUS_LABELS[activity.stimulusClass]}`);
    }
  } else if (settings.template === 'social_minimal') {
    const bowls = Math.max(1, Math.round(activity.workKj / 240));
    lines.push(
      `🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · 爬升 +${activity.elevationM}m`
    );
    if (hasPower) {
      lines.push(
        `⚡ 均功/NP ${Math.round(activity.avgWatts)}W / ${Math.round(activity.npWatts)}W · TSS ${Math.round(activity.tss)}`
      );
      lines.push(`🍚 真实消耗 ${activity.workKj.toLocaleString()} kJ（约 ${bowls} 碗米饭，记得补碳）`);
    } else if (activity.avgHr) {
      lines.push(`❤️ 平均心率 ${activity.avgHr} bpm · ${STIMULUS_LABELS[activity.stimulusClass]}`);
    }
    lines.push(`🏷 今日标签: ${STIMULUS_LABELS[activity.stimulusClass]}`);
  } else {
    // 'compact' & 'detailed'
    if (hasPower) {
      lines.push(
        `⚡ NP ${Math.round(activity.npWatts)}W · IF ${activity.intensityFactor.toFixed(2)} · TSS ${Math.round(activity.tss)} · 做功 ${activity.workKj.toLocaleString()} kJ`
      );
    } else {
      lines.push(
        `🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · 爬升 +${activity.elevationM}m${activity.avgHr ? ` · 均心率 ${activity.avgHr} bpm` : ''}`
      );
    }

    if (peakParts.length > 0) {
      lines.push(`🔥 连续峰值: ${peakParts.join(' | ')}`);
    }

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
  }

  if (settings.includeSignature) {
    const linkPart = settings.includeShareLink
      ? ` → hub.cycline.top`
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
