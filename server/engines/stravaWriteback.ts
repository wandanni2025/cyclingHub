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
export const MARKER_START_EN = '─── CyclingHub Ride Report ───';
export const MARKER_END_EN = '──────────────────────────────';

export const DEFAULT_CUSTOM_WRITEBACK_TEMPLATE = [
  '🚴 {distance} · {duration} · 爬升 {elevation}',
  '⚡ NP {np}（均功 {avg_watts}）· IF {if} · TSS {tss}',
  '🔥 连续峰值: {peaks}',
  '⛰ 核心分段: {blocks}',
  '🍚 消耗 {kj}（约 {rice}）· 心率 {avg_hr}',
].join('\n');

export const DEFAULT_CUSTOM_WRITEBACK_TEMPLATE_EN = [
  '🚴 {distance} · {duration} · Elev {elevation}',
  '⚡ NP {np} (Avg {avg_watts}) · IF {if} · TSS {tss}',
  '🔥 Peak Power: {peaks}',
  '⛰ Key Efforts: {blocks}',
  '🍚 Energy {kj} (~{rice}) · Avg HR {avg_hr}',
].join('\n');

const MARKER_PAIRS: ReadonlyArray<readonly [string, string]> = [
  [MARKER_START, MARKER_END],
  [MARKER_START_EN, MARKER_END_EN],
];

/**
 * Locates any CyclingHub report marker block (Chinese or English) inside raw description.
 * Returns the earliest complete start..end span so switching languages never duplicates blocks.
 */
function findCyclingHubBlock(raw: string): {
  startIdx: number;
  endIdx: number;
  endMarkerLen: number;
} | null {
  let best: { startIdx: number; endIdx: number; endMarkerLen: number } | null = null;
  for (const [startMarker, endMarker] of MARKER_PAIRS) {
    const sIdx = raw.indexOf(startMarker);
    if (sIdx < 0) continue;
    const eIdx = raw.indexOf(endMarker, sIdx + startMarker.length);
    if (eIdx <= sIdx) continue;
    if (!best || sIdx < best.startIdx) {
      best = { startIdx: sIdx, endIdx: eIdx, endMarkerLen: endMarker.length };
    }
  }
  return best;
}

/**
 * Extracts the rider's own handwritten Strava description by stripping out any existing
 * CyclingHub report block (Chinese or English marker pair), preserving text before and after.
 */
export function extractUserHandwrittenNote(rawDescription: string | null | undefined): {
  userNote: string;
  hasCyclingHubBlock: boolean;
} {
  const raw = (rawDescription || '').trim();
  if (!raw) return { userNote: '', hasCyclingHubBlock: false };
  const found = findCyclingHubBlock(raw);
  if (!found) {
    return { userNote: raw, hasCyclingHubBlock: false };
  }
  const before = raw.slice(0, found.startIdx).trimEnd();
  const after = raw.slice(found.endIdx + found.endMarkerLen).trimStart();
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

const STIMULUS_LABELS_EN: Record<ActivityRecord['stimulusClass'], string> = {
  recovery: 'Active Recovery',
  endurance: 'Aerobic Endurance',
  tempo_threshold: 'Tempo & Threshold',
  vo2_climb: 'VO2max Climb',
  race_stochastic: 'Race Surge',
  mixed_quality: 'Long Mixed Quality',
};

const BLOCK_KIND_EN: Record<string, string> = {
  爬坡高强度段: 'Hard Climb',
  爬坡工作段: 'Climb Effort',
  '冲刺/拉扯': 'Sprint / Surge',
  冲刺: 'Sprint',
  拉扯: 'Surge',
  短高强度: 'Anaerobic Effort',
  无氧: 'Anaerobic',
  'VO2/爬坡段': 'VO2max Climb',
  '阈值/节奏段': 'Threshold / Tempo',
  持续工作段: 'Sustained Effort',
  爬坡阈值: 'Climbing Threshold',
  阈值: 'Threshold',
  甜区: 'Sweet Spot',
  节奏: 'Tempo',
  耐力: 'Endurance',
  恢复: 'Recovery',
  陡坡发力: 'Steep Surge',
  长坡稳定: 'Steady Climb',
  间歇做功: 'Interval Effort',
  平路巡航: 'Flat Tempo',
  综合做功: 'Mixed Effort',
};

function localizeBlockKind(kind: string, locale: 'zh' | 'en'): string {
  if (locale !== 'en') return kind;
  if (BLOCK_KIND_EN[kind]) return BLOCK_KIND_EN[kind];
  if (!/[\u4e00-\u9fa5]/.test(kind)) return kind;
  const translated = kind
    .replace(/陡坡/g, 'Steep ')
    .replace(/长坡/g, 'Long Climb ')
    .replace(/爬坡/g, 'Climb ')
    .replace(/冲刺/g, 'Sprint ')
    .replace(/无氧/g, 'Anaerobic ')
    .replace(/阈值/g, 'Threshold ')
    .replace(/甜区/g, 'Sweet Spot ')
    .replace(/节奏/g, 'Tempo ')
    .replace(/耐力/g, 'Endurance ')
    .replace(/恢复/g, 'Recovery ')
    .replace(/高强度/g, 'Hard ')
    .replace(/间歇/g, 'Interval ')
    .replace(/工作段|做功段|做功/g, 'Effort ')
    .replace(/发力/g, 'Effort ')
    .replace(/段/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\u4e00-\u9fa5]/.test(translated) ? 'Key Effort' : translated || 'Key Effort';
}

function getStimulusLabel(
  stimulusClass: ActivityRecord['stimulusClass'],
  locale: 'zh' | 'en'
): string {
  if (locale === 'en') {
    return STIMULUS_LABELS_EN[stimulusClass] || STIMULUS_LABELS_EN.endurance;
  }
  return STIMULUS_LABELS[stimulusClass] || STIMULUS_LABELS.endurance;
}

function formatSubjectiveFeelTag(activity: ActivityRecord, locale: 'zh' | 'en'): string {
  const isEn = locale === 'en';
  const resolved =
    activity.subjectiveFeel ||
    (typeof activity.feel === 'number'
      ? activity.feel <= 2
        ? 'fresh'
        : activity.feel >= 4
          ? 'heavy'
          : 'normal'
      : null);
  const parts: string[] = [];
  if (resolved === 'fresh') parts.push(isEn ? 'Legs Fresh' : '腿感轻松');
  else if (resolved === 'normal') parts.push(isEn ? 'Legs Solid' : '腿感刚好');
  else if (resolved === 'heavy') parts.push(isEn ? 'Legs Heavy' : '腿感偏沉');
  if (typeof activity.rpe === 'number' && activity.rpe >= 1 && activity.rpe <= 10) {
    parts.push(`RPE ${Math.round(activity.rpe)}`);
  }
  return parts.join(' · ');
}

/**
 * Resolves a crisp, zero-fluff 1-line Coach insight for Strava writeback:
 * 1. Explicit LLM one-liner (when passed)
 * 2. Cached single-ride AI Coach review (`定调：` / `Verdict:` line — $0 extra LLM cost!)
 * 3. Deterministic telemetry + subjective-feel coach read
 */
export function extractCoachOneLinerForWriteback(
  activity: ActivityRecord,
  locale: 'zh' | 'en' = 'zh',
  explicitAiOneLiner?: string
): string {
  const isEn = locale === 'en';
  const explicit = (explicitAiOneLiner || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  if (explicit) return explicit.slice(0, isEn ? 110 : 68);

  // Reuse cached single-ride AI Coach review when language matches
  const cachedReview = (activity.aiReview || '').replace(/\*\*/g, '').trim();
  if (cachedReview) {
    const hasCjk = /[\u4e00-\u9fa5]/.test(cachedReview);
    if ((!isEn && hasCjk) || (isEn && !hasCjk)) {
      const firstLine =
        cachedReview
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length >= 6) || '';
      const stripped = firstLine
        .replace(/^(?:1\.\s*)?(?:定调|结论|点评|Verdict|Summary)\s*[:：]\s*/i, '')
        .trim();
      if (stripped.length >= 6) {
        return stripped.length > (isEn ? 105 : 58)
          ? `${stripped.slice(0, isEn ? 102 : 55)}…`
          : stripped;
      }
    }
  }

  // Deterministic telemetry + leg-feel coach verdict ($0 LLM cost)
  const feelTag =
    activity.subjectiveFeel ||
    (typeof activity.feel === 'number'
      ? activity.feel <= 2
        ? 'fresh'
        : activity.feel >= 4
          ? 'heavy'
          : 'normal'
      : null);
  const lateBlock = (activity.workBlocks || []).find((b) => b.placement === 'late');
  const decoup =
    typeof activity.decouplingPct === 'number' && Number.isFinite(activity.decouplingPct)
      ? activity.decouplingPct
      : null;

  if (feelTag === 'heavy' && !activity.countsAsQuality && activity.intensityFactor < 0.78) {
    return isEn
      ? 'Legs felt heavy at aerobic watts — prioritize sleep, carbs & an easy spin tomorrow.'
      : '有氧功率下腿感偏沉，先补碳早睡、明天轻松溜腿排酸。';
  }
  if (lateBlock && lateBlock.durationSec >= 300) {
    const min = Math.round(lateBlock.durationSec / 60);
    const pct = lateBlock.pctFtp ? `${Math.round(lateBlock.pctFtp)}% FTP` : `${Math.round(lateBlock.avgWatts)}W`;
    return isEn
      ? `Strong late durability (${min}m @ ${pct})${activity.countsAsQuality ? ' — refuel carbs & spin easy tomorrow.' : ' — aerobic engine holding steady.'}`
      : `后程输出保持扎实（${min}m@${pct}），${activity.countsAsQuality ? '记得及时补碳，明天轻松恢复。' : '耐力底盘在线。'}`;
  }
  if (decoup !== null && Math.abs(decoup) <= 4.5 && activity.movingSec >= 3600) {
    return isEn
      ? `Rock-solid aerobic efficiency (Pw:Hr ${decoup}%) — ready to build into the next key session.`
      : `功率心率解耦仅 ${decoup}%，有氧底座扎实，可稳步衔接下节质量课。`;
  }
  if (activity.countsAsQuality || activity.intensityFactor >= 0.85) {
    return isEn
      ? `Key quality stimulus banked (TSS ${Math.round(activity.tss)}) — refuel carbs within 2h and absorb.`
      : `高质量刺激到位（TSS ${Math.round(activity.tss)}），2h 内补碳水蛋白护吸收，明天轻松溜腿。`;
  }
  if (activity.stimulusClass === 'recovery') {
    return isEn
      ? 'Disciplined recovery spin — banking freshness for the next hard effort.'
      : '轻松排酸节奏克制，正好为下一节质量课蓄满状态。';
  }
  return isEn
    ? `Solid aerobic base deposit (${activity.workKj.toLocaleString()} kJ) — steady brick in the wall.`
    : `稳态有氧累积扎实（${activity.workKj.toLocaleString()} kJ），稳步垫高耐力底盘。`;
}

function renderCustomTemplateLines(
  rawTemplate: string | undefined,
  activity: ActivityRecord,
  peakParts: string[],
  options?: { aiOneLiner?: string; locale?: 'zh' | 'en' }
): string[] {
  const locale: 'zh' | 'en' = options?.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const defaultTpl = isEn ? DEFAULT_CUSTOM_WRITEBACK_TEMPLATE_EN : DEFAULT_CUSTOM_WRITEBACK_TEMPLATE;
  const tpl = (rawTemplate && rawTemplate.trim() ? rawTemplate : defaultTpl).slice(0, 800);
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
              }(${localizeBlockKind(b.kind, locale)})`
          )
          .join(' · ')
      : '';
  const blocksList =
    activity.workBlocks && activity.workBlocks.length > 0
      ? activity.workBlocks
          .slice(0, 4)
          .map((b) => {
            const elev = b.elevationGainM && b.elevationGainM >= 15 ? ` +${Math.round(b.elevationGainM)}m` : '';
            const late = b.placement === 'late' ? (isEn ? ' · Late hold' : ' · 后程保持') : '';
            return `  • ${localizeBlockKind(b.kind, locale)} ${fmtDur(b.durationSec)} @ ${
              b.pctFtp ? `${Math.round(b.pctFtp)}% FTP` : `${Math.round(b.avgWatts)}W`
            }${elev}${late}`;
          })
          .join('\n')
      : '';

  const riceVal =
    activity.workKj > 0
      ? (() => {
          const bowls = Math.max(1, Math.round(activity.workKj / 240));
          return isEn ? `${bowls} ${bowls === 1 ? 'bowl' : 'bowls'} of rice` : `${bowls} 碗米饭`;
        })()
      : '';
  const stimText = getStimulusLabel(activity.stimulusClass, locale);
  const avgWattsVal =
    activity.avgWatts > 0
      ? `${Math.round(activity.avgWatts)}W`
      : hasPower
        ? `${Math.round(activity.npWatts)}W`
        : '';
  const hrVal = activity.avgHr && activity.avgHr > 0 ? `${Math.round(activity.avgHr)} bpm` : '';
  const decoupVal =
    activity.decouplingPct !== null && activity.decouplingPct !== undefined
      ? `${activity.decouplingPct}%`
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
    avg_watts: avgWattsVal,
    均功: avgWattsVal,
    if: hasPower ? activity.intensityFactor.toFixed(2) : '',
    tss: hasPower || activity.tss > 0 ? String(Math.round(activity.tss)) : '',
    kj: activity.workKj > 0 ? `${activity.workKj.toLocaleString()} kJ` : '',
    做功: activity.workKj > 0 ? `${activity.workKj.toLocaleString()} kJ` : '',
    rice: riceVal,
    米饭: riceVal,
    avg_hr: hrVal,
    心率: hrVal,
    decoupling: decoupVal,
    解耦: decoupVal,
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
    stimulus: stimText,
    刺激: stimText,
    feel: formatSubjectiveFeelTag(activity, locale),
    体感: formatSubjectiveFeelTag(activity, locale),
    coach: extractCoachOneLinerForWriteback(activity, locale, options?.aiOneLiner),
    私教: extractCoachOneLinerForWriteback(activity, locale, options?.aiOneLiner),
    ai_comment: extractCoachOneLinerForWriteback(activity, locale, options?.aiOneLiner),
    ai点评: extractCoachOneLinerForWriteback(activity, locale, options?.aiOneLiner),
  };

  const TOKEN_RE = /\{([a-z0-9_\u4e00-\u9fa5]+)\}/gi;
  const outLines: string[] = [];

  for (const rawLine of tpl.split(/\r?\n/).slice(0, 16)) {
    if (!rawLine.trim()) continue;
    // Do not duplicate boundary markers if user pasted them into custom template
    if (
      rawLine.includes(MARKER_START) ||
      rawLine.includes(MARKER_END) ||
      rawLine.includes(MARKER_START_EN) ||
      rawLine.includes(MARKER_END_EN)
    ) {
      continue;
    }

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
      // Strip parenthetical sub-notes whose inner token resolved empty, e.g. `（均功 ）`, `(Avg )`, `(~)` or `(约 )`
      rendered = rendered
        .replace(/[（(][^）()]*?(?:均功|Avg|约|~|IF|HR|心率|解耦|Decoupling)\s*[）)]/gi, (m) =>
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
  options?: { shareSlug?: string; aiOneLiner?: string; locale?: 'zh' | 'en' }
): { blockText: string; payloadHash: string } {
  const locale: 'zh' | 'en' = options?.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const startMarker = isEn ? MARKER_START_EN : MARKER_START;
  const endMarker = isEn ? MARKER_END_EN : MARKER_END;
  const stimLabel = getStimulusLabel(activity.stimulusClass, locale);
  const feelBadge = formatSubjectiveFeelTag(activity, locale);
  const coachNoteEnabled = settings.includeCoachNote !== false;
  const resolvedCoachLine = coachNoteEnabled
    ? extractCoachOneLinerForWriteback(activity, locale, options?.aiOneLiner)
    : '';

  const lines: string[] = [startMarker];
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
    const customLines = renderCustomTemplateLines(settings.customTemplate, activity, peakParts, {
      aiOneLiner: options?.aiOneLiner,
      locale,
    });
    if (customLines.length > 0) {
      lines.push(...customLines);
    } else {
      lines.push(
        isEn
          ? `🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · Elev +${activity.elevationM}m`
          : `🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · 爬升 +${activity.elevationM}m`
      );
    }
  } else if (settings.template === 'climb_blocks') {
    lines.push(
      isEn
        ? `⛰ ${activity.distanceKm} km · Elev +${activity.elevationM}m · ${fmtDur(activity.movingSec)}${hasPower ? ` · NP ${Math.round(activity.npWatts)}W (IF ${activity.intensityFactor.toFixed(2)})` : ''}`
        : `⛰ ${activity.distanceKm} km · 爬升 +${activity.elevationM}m · ${fmtDur(activity.movingSec)}${hasPower ? ` · NP ${Math.round(activity.npWatts)}W (IF ${activity.intensityFactor.toFixed(2)})` : ''}`
    );
    const climbPeaks = ['300', '1200']
      .map((sec) => {
        const hit = activity.cpWindows?.[sec];
        return hit && hit.watts > 0 ? `${sec === '300' ? '5m' : '20m'} ${Math.round(hit.watts)}W` : null;
      })
      .filter(Boolean);
    if (climbPeaks.length > 0) {
      lines.push(
        isEn
          ? `🔥 Peak Power: ${climbPeaks.join(' | ')} · ${activity.workKj.toLocaleString()} kJ`
          : `🔥 持续输出峰值: ${climbPeaks.join(' | ')} · 累计做功 ${activity.workKj.toLocaleString()} kJ`
      );
    }
    if (activity.workBlocks && activity.workBlocks.length > 0) {
      lines.push(
        isEn
          ? `📍 Key Efforts (${activity.workBlocks.length} ${activity.workBlocks.length === 1 ? 'block' : 'blocks'}):`
          : `📍 核心做功分段（共 ${activity.workBlocks.length} 段）:`
      );
      for (const b of activity.workBlocks.slice(0, 4)) {
        const elev = b.elevationGainM && b.elevationGainM >= 15 ? ` +${Math.round(b.elevationGainM)}m` : '';
        const late = b.placement === 'late' ? (isEn ? ' · Late hold' : ' · 后程保持') : '';
        lines.push(
          `  • ${localizeBlockKind(b.kind, locale)} ${fmtDur(b.durationSec)} @ ${b.pctFtp ? `${Math.round(b.pctFtp)}% FTP` : `${Math.round(b.avgWatts)}W`}${elev}${late}`
        );
      }
    } else {
      lines.push(`🧭 ${stimLabel}`);
    }
  } else if (settings.template === 'social_minimal') {
    const bowls = Math.max(1, Math.round(activity.workKj / 240));
    lines.push(
      isEn
        ? `🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · Elev +${activity.elevationM}m`
        : `🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · 爬升 +${activity.elevationM}m`
    );
    if (hasPower) {
      lines.push(
        isEn
          ? `⚡ Avg/NP ${Math.round(activity.avgWatts)}W / ${Math.round(activity.npWatts)}W · TSS ${Math.round(activity.tss)}`
          : `⚡ 均功/NP ${Math.round(activity.avgWatts)}W / ${Math.round(activity.npWatts)}W · TSS ${Math.round(activity.tss)}`
      );
      lines.push(
        isEn
          ? `🍚 Energy ${activity.workKj.toLocaleString()} kJ (~${bowls} ${bowls === 1 ? 'bowl' : 'bowls'} of rice — refuel carbs!)`
          : `🍚 真实消耗 ${activity.workKj.toLocaleString()} kJ（约 ${bowls} 碗米饭，记得补碳）`
      );
    } else if (activity.avgHr) {
      lines.push(
        isEn
          ? `❤️ Avg HR ${activity.avgHr} bpm · ${stimLabel}`
          : `❤️ 平均心率 ${activity.avgHr} bpm · ${stimLabel}`
      );
    }
    lines.push(isEn ? `🏷 Focus: ${stimLabel}` : `🏷 今日标签: ${stimLabel}`);
  } else {
    // 'compact' & 'detailed'
    if (hasPower) {
      lines.push(
        isEn
          ? `⚡ NP ${Math.round(activity.npWatts)}W · Avg ${Math.round(activity.avgWatts)}W · IF ${activity.intensityFactor.toFixed(2)} · TSS ${Math.round(activity.tss)} · ${activity.workKj.toLocaleString()} kJ`
          : `⚡ NP ${Math.round(activity.npWatts)}W · IF ${activity.intensityFactor.toFixed(2)} · TSS ${Math.round(activity.tss)} · 做功 ${activity.workKj.toLocaleString()} kJ`
      );
    } else {
      lines.push(
        isEn
          ? `🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · Elev +${activity.elevationM}m${activity.avgHr ? ` · Avg HR ${activity.avgHr} bpm` : ''}`
          : `🚴 ${activity.distanceKm} km · ${fmtDur(activity.movingSec)} · 爬升 +${activity.elevationM}m${activity.avgHr ? ` · 均心率 ${activity.avgHr} bpm` : ''}`
      );
    }

    if (peakParts.length > 0) {
      lines.push(
        isEn ? `🔥 Peak Power: ${peakParts.join(' | ')}` : `🔥 连续峰值: ${peakParts.join(' | ')}`
      );
    }

    if (activity.workBlocks && activity.workBlocks.length > 0) {
      const top = activity.workBlocks.slice(0, settings.template === 'detailed' ? 4 : 2);
      const blockStr = top
        .map(
          (b) =>
            `${fmtDur(b.durationSec)}@${b.pctFtp ? `${Math.round(b.pctFtp)}%` : `${Math.round(b.avgWatts)}W`}(${localizeBlockKind(b.kind, locale)})`
        )
        .join(' · ');
      lines.push(isEn ? `⛰ Key Efforts: ${blockStr}` : `⛰ 真实做功块: ${blockStr}`);
    }

    if (settings.template === 'detailed') {
      const decoup =
        activity.decouplingPct !== null && activity.decouplingPct !== undefined
          ? isEn
            ? ` · Pw:Hr Decoupling ${activity.decouplingPct}%`
            : ` · 功率心率解耦 ${activity.decouplingPct}%`
          : '';
      lines.push(
        isEn
          ? `🧭 Stimulus: ${stimLabel}${decoup}${feelBadge ? ` · ${feelBadge}` : ''}${activity.countsAsQuality ? ' (counts as weekly quality session — prioritize recovery)' : ''}`
          : `🧭 刺激判定: ${stimLabel}${decoup}${feelBadge ? ` · ${feelBadge}` : ''}${activity.countsAsQuality ? '（计入本周质量刺激，注意恢复）' : ''}`
      );
    } else {
      lines.push(`🧭 ${stimLabel}${feelBadge ? ` · ${feelBadge}` : ''}`);
    }
  }

  if (settings.template !== 'custom' && coachNoteEnabled && resolvedCoachLine) {
    lines.push(
      isEn
        ? `🤖 Coach Note: ${resolvedCoachLine}`
        : `🤖 私教点评: ${resolvedCoachLine}`
    );
  }

  if (settings.includeSignature) {
    const linkPart = settings.includeShareLink ? ` → hub.cycline.top` : '';
    lines.push(
      isEn
        ? `📊 AI Cycling Coach Review & Post-Ride Fueling${linkPart || ' by CyclingHub'}`
        : `📊 AI 骑行私教深度复盘 & 一句话记练后餐${linkPart || ' by CyclingHub'}`
    );
  }

  lines.push(endMarker);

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
 * Recognizes BOTH Chinese and English marker pairs so switching languages never duplicates
 * or overwrites the user's own custom notes.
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
  const found = findCyclingHubBlock(existing);
  const hasMarker = found !== null;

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
  if (found) {
    const before = existing.slice(0, found.startIdx).trimEnd();
    const after = existing.slice(found.endIdx + found.endMarkerLen).trimStart();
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
