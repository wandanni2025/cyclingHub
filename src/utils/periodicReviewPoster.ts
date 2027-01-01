import type {
  DailyReviewPayload,
  HexagonDimensionKey,
  MonthlyReviewPayload,
  PeriodicEarnedPrItem,
  PeriodicReviewBarPoint,
  PeriodicReviewEditorialMeta,
  PeriodicReviewPeriod,
  PeriodicReviewRecordItem,
  WeeklyReviewPayload,
  YearlyReviewPayload,
} from '../types';
import { encodeQrMatrix } from './qrCode';

export interface PosterMetricRow {
  label: string;
  badge: string | null;
  val: string;
  unit: string;
}

export interface PosterEarnedPrTile {
  windowLabel: PeriodicEarnedPrItem['windowLabel'];
  kind: PeriodicEarnedPrItem['kind'];
  tag: string;       // e.g. "★ 20m PR" or "20m 90天最佳"
  val: string;       // e.g. "221W"
  sub: string;       // e.g. "4.4 W/kg · +4W"
  highlight: boolean;
}

export interface PeriodicPosterModel {
  period: PeriodicReviewPeriod;
  periodTitle: string;
  displayName: string;
  personaTitle: string;
  wKgLine: string;
  rankLine: string;
  highlightLine: string;
  metrics: PosterMetricRow[];
  radarDimensions: Array<{
    key: HexagonDimensionKey;
    shortLabel: string;
    percentile: number;
  }>;
  radarPctLine: string;
  rhythmTitle: string;
  rhythmHighlight: string;
  bars: PeriodicReviewBarPoint[];
  earnedPrSectionTitle: string;
  earnedPrSectionMeta: string;
  earnedPrTiles: PosterEarnedPrTile[];
  records: PeriodicReviewRecordItem[];
  shareUrl: string;
  downloadSlug: string;
}

const RADAR_SHORT_EN: Record<HexagonDimensionKey, string> = {
  sprint: 'SPR',
  anaerobic: 'ANA',
  vo2max: 'VO2',
  threshold: 'THR',
  durability: 'DUR',
  climbing: 'CLM',
};

export function formatPosterRadarShortLabel(
  dim: { key: HexagonDimensionKey; shortLabel: string },
  isEn: boolean
): string {
  if (isEn) return RADAR_SHORT_EN[dim.key] || dim.shortLabel;
  return dim.shortLabel === 'VO2max' ? 'VO2' : dim.shortLabel;
}

export function formatPosterBarLabel(label: string): string {
  const mMonth = label.match(/^(\d{1,2})月$/);
  if (mMonth) return mMonth[1];
  const mRange = label.match(/^(.+)日$/);
  if (mRange) return mRange[1];
  return label;
}

function fmtFatShort(kj: number, isEn: boolean): string {
  const kg = kj / 7700;
  if (kj <= 0) return '—';
  if (kg < 1) return isEn ? `≈ ${Math.round(kg * 1000)}g fat` : `≈ ${Math.round(kg * 1000)}g 脂肪当量`;
  return isEn ? `≈ ${kg.toFixed(1)}kg fat` : `≈ ${kg.toFixed(1)} kg 脂肪当量`;
}

function buildEarnedPrDisplay(
  ed: PeriodicReviewEditorialMeta,
  isEn: boolean,
  extraMeta?: string
): {
  earnedPrSectionTitle: string;
  earnedPrSectionMeta: string;
  earnedPrTiles: PosterEarnedPrTile[];
} {
  const raw = Array.isArray(ed.earnedPrs) ? ed.earnedPrs : [];
  if (raw.length === 0) {
    return {
      earnedPrSectionTitle: '',
      earnedPrSectionMeta: '',
      earnedPrTiles: [],
    };
  }
  const picked =
    raw.length <= 4
      ? raw
      : [
          ...raw.filter((p) => p.kind === 'all_time_pr'),
          ...raw.filter((p) => p.kind === '90d_best'),
        ]
          .slice(0, 4)
          .sort((a, b) => a.windowSec - b.windowSec);

  const hasAllTime = picked.some((p) => p.kind === 'all_time_pr');
  const has90d = picked.some((p) => p.kind === '90d_best');
  const earnedPrSectionTitle =
    hasAllTime && !has90d
      ? isEn
        ? 'All-Time Power PRs'
        : '个人历史最佳'
      : !hasAllTime && has90d
        ? isEn
          ? '90-Day Bests'
          : '近 90 天最佳'
        : isEn
          ? 'Power Breakthroughs'
          : '功率突破';

  const earnedPrTiles: PosterEarnedPrTile[] = picked.map((p) => {
    const isAllTime = p.kind === 'all_time_pr';
    const deltaPart = p.deltaWatts !== null && p.deltaWatts > 0 ? ` · +${p.deltaWatts}W` : '';
    return {
      windowLabel: p.windowLabel,
      kind: p.kind,
      tag: isAllTime
        ? `★ ${p.windowLabel} PR`
        : isEn
          ? `${p.windowLabel} 90d Best`
          : `${p.windowLabel} 90天最佳`,
      val: `${p.watts}W`,
      sub: `${p.wKg.toFixed(1)} W/kg${deltaPart}`,
      highlight: isAllTime,
    };
  });

  return {
    earnedPrSectionTitle,
    earnedPrSectionMeta: extraMeta || `FTP ${ed.ftp}W · ${ed.wKg.toFixed(2)} W/kg`,
    earnedPrTiles,
  };
}

function buildRadarPctLine(ed: PeriodicReviewEditorialMeta, isEn: boolean): string {
  return isEn
    ? `Top ${(100 - ed.overallPercentile).toFixed(1)}% overall`
    : `能力超越 ${ed.overallPercentile.toFixed(1)}%`;
}

export function buildPeriodicPosterModel(params: {
  period: PeriodicReviewPeriod;
  isEn: boolean;
  nickname: string;
  daily?: DailyReviewPayload | null;
  weekly?: WeeklyReviewPayload | null;
  monthly?: MonthlyReviewPayload | null;
  yearly?: YearlyReviewPayload | null;
}): PeriodicPosterModel | null {
  const { period, isEn, nickname, daily, weekly, monthly, yearly } = params;
  const displayName = nickname.trim() || (isEn ? 'Rider' : '骑行者');
  const shareUrl = 'https://hub.cycline.top';

  if (period === 'yearly' && yearly) {
    const ed = yearly.editorial;
    const distBadge =
      yearly.yoyDistDeltaPct !== null
        ? isEn
          ? `${yearly.yoyDistDeltaPct >= 0 ? '+' : ''}${yearly.yoyDistDeltaPct}% YoY`
          : `同比 ${yearly.yoyDistDeltaPct >= 0 ? '+' : ''}${yearly.yoyDistDeltaPct}%`
        : yearly.distanceKm >= 2000
          ? isEn
            ? `≈ ${(yearly.distanceKm / 40075).toFixed(2)}× Earth`
            : `≈ 绕赤道 ${(yearly.distanceKm / 40075).toFixed(2)} 圈`
          : isEn
            ? `${yearly.ridesCount} rides`
            : `${yearly.ridesCount} 场骑行`;

    const prBlock = buildEarnedPrDisplay(ed, isEn);

    return {
      period,
      periodTitle: isEn ? `${yearly.year} Cycling Review` : `${yearly.year} 年度骑行战报`,
      displayName,
      personaTitle: isEn ? ed.riderTypeEn : ed.riderTypeZh,
      wKgLine: isEn
        ? `${ed.wKg.toFixed(2)} W/kg · Top ${(100 - ed.overallPercentile).toFixed(1)}%`
        : `${ed.wKg.toFixed(2)} W/kg · 超越 ${ed.overallPercentile.toFixed(1)}%`,
      rankLine: isEn ? ed.rankBadgeEn : ed.rankBadgeZh,
      highlightLine: isEn ? ed.posterHeadlineEn : ed.posterHeadlineZh,
      metrics: [
        {
          label: isEn ? 'Distance' : '骑行距离',
          badge: distBadge,
          val: yearly.distanceKm.toLocaleString(),
          unit: 'km',
        },
        {
          label: isEn ? 'Time' : '运动时长',
          badge: isEn ? `${yearly.activeDays} days` : `出勤 ${yearly.activeDays} 天`,
          val: (yearly.durationSec / 3600).toFixed(1),
          unit: 'h',
        },
        {
          label: isEn ? 'Elevation' : '累计爬升',
          badge:
            yearly.elevationM >= 1000
              ? isEn
                ? `≈ ${yearly.everests.toFixed(1)}× Everest`
                : `≈ ${yearly.everests.toFixed(1)} 座珠峰`
              : null,
          val: yearly.elevationM.toLocaleString(),
          unit: 'm',
        },
        {
          label: isEn ? 'Energy Burn' : '能量消耗',
          badge: fmtFatShort(yearly.totalKj, isEn),
          val: yearly.totalKj.toLocaleString(),
          unit: 'kJ',
        },
      ],
      radarDimensions: ed.radarDimensions,
      radarPctLine: buildRadarPctLine(ed, isEn),
      rhythmTitle: isEn ? '12-Month Distance' : '12 个月里程节奏',
      rhythmHighlight: isEn ? ed.chartPeakEn : ed.chartPeakZh,
      bars: ed.bars,
      ...prBlock,
      records: ed.records.slice(0, 2),
      shareUrl,
      downloadSlug: `cyclinghub-${yearly.year}`,
    };
  }

  if (period === 'monthly' && monthly?.editorial) {
    const ed = monthly.editorial;
    const monthNum = Number(monthly.monthKey.slice(5, 7)) || 1;
    const prBlock = buildEarnedPrDisplay(
      ed,
      isEn,
      `FTP ${ed.ftp}W · ↗ ${monthly.elevationM.toLocaleString()}m`
    );

    return {
      period,
      periodTitle: isEn ? `${monthly.labelEn} Review` : `${monthly.labelZh}骑行战报`,
      displayName,
      personaTitle: isEn ? ed.riderTypeEn : ed.riderTypeZh,
      wKgLine: isEn
        ? `${ed.wKg.toFixed(2)} W/kg · Top ${(100 - ed.overallPercentile).toFixed(1)}%`
        : `${ed.wKg.toFixed(2)} W/kg · 超越 ${ed.overallPercentile.toFixed(1)}%`,
      rankLine: isEn ? ed.rankBadgeEn : ed.rankBadgeZh,
      highlightLine: isEn ? ed.posterHeadlineEn : ed.posterHeadlineZh,
      metrics: [
        {
          label: isEn ? 'Distance' : '骑行距离',
          badge: isEn ? `${monthly.ridesCount} rides` : `${monthly.ridesCount} 场骑行`,
          val: Math.round(monthly.distanceKm).toLocaleString(),
          unit: 'km',
        },
        {
          label: isEn ? 'Time' : '运动时长',
          badge: isEn ? `${monthly.activeDays} active days` : `出勤 ${monthly.activeDays} 天`,
          val: (monthly.durationSec / 3600).toFixed(1),
          unit: 'h',
        },
        {
          label: isEn ? 'Total Load' : '训练负荷',
          badge: fmtFatShort(monthly.totalKj, isEn),
          val: monthly.totalTss.toLocaleString(),
          unit: 'TSS',
        },
      ],
      radarDimensions: ed.radarDimensions,
      radarPctLine: buildRadarPctLine(ed, isEn),
      rhythmTitle: isEn ? 'Weekly TSS Rhythm' : `${monthNum} 月每周负荷节奏`,
      rhythmHighlight: isEn
        ? `${ed.chartPeakEn} · ${monthly.activeDays}d`
        : `${ed.chartPeakZh} · 出勤 ${monthly.activeDays} 天`,
      bars: ed.bars,
      ...prBlock,
      records: ed.records.slice(0, 2),
      shareUrl,
      downloadSlug: `cyclinghub-${monthly.monthKey}`,
    };
  }

  if (period === 'weekly' && weekly?.editorial) {
    const ed = weekly.editorial;
    const wkLabel = weekly.weekKey.replace('-', ' · ');
    const activeRideDays = ed.bars.filter((b) => b.value > 0).length;
    const prBlock = buildEarnedPrDisplay(
      ed,
      isEn,
      `FTP ${ed.ftp}W · ↗ ${weekly.elevationM.toLocaleString()}m`
    );

    return {
      period,
      periodTitle: isEn ? `${wkLabel} Weekly Review` : `${wkLabel} 周度骑行战报`,
      displayName,
      personaTitle: isEn ? ed.riderTypeEn : ed.riderTypeZh,
      wKgLine: isEn
        ? `${ed.wKg.toFixed(2)} W/kg · Top ${(100 - ed.overallPercentile).toFixed(1)}%`
        : `${ed.wKg.toFixed(2)} W/kg · 超越 ${ed.overallPercentile.toFixed(1)}%`,
      rankLine: isEn ? ed.rankBadgeEn : ed.rankBadgeZh,
      highlightLine: isEn ? ed.posterHeadlineEn : ed.posterHeadlineZh,
      metrics: [
        {
          label: isEn ? 'Distance' : '骑行距离',
          badge: isEn ? `${weekly.ridesCount} rides` : `${weekly.ridesCount} 场骑行`,
          val: weekly.distanceKm.toFixed(1),
          unit: 'km',
        },
        {
          label: isEn ? 'Time' : '运动时长',
          badge:
            weekly.ridesCount > 0
              ? isEn
                ? `avg ${(weekly.durationSec / 3600 / weekly.ridesCount).toFixed(1)}h`
                : `场均 ${(weekly.durationSec / 3600 / weekly.ridesCount).toFixed(1)}h`
              : null,
          val: (weekly.durationSec / 3600).toFixed(1),
          unit: 'h',
        },
        {
          label: isEn ? 'Total Load' : '训练负荷',
          badge: fmtFatShort(weekly.totalKj, isEn),
          val: String(weekly.totalTss),
          unit: 'TSS',
        },
      ],
      radarDimensions: ed.radarDimensions,
      radarPctLine: buildRadarPctLine(ed, isEn),
      rhythmTitle: isEn ? '7-Day TSS Rhythm' : '本周 7 天负荷节奏',
      rhythmHighlight:
        activeRideDays > 0
          ? isEn
            ? `${ed.chartPeakEn} · ${activeRideDays}d`
            : `${ed.chartPeakZh} · 出勤 ${activeRideDays} 天`
          : isEn
            ? ed.chartPeakEn
            : ed.chartPeakZh,
      bars: ed.bars,
      ...prBlock,
      records: ed.records.slice(0, 2),
      shareUrl,
      downloadSlug: `cyclinghub-${weekly.weekKey}`,
    };
  }

  if (period === 'daily' && daily?.editorial) {
    const ed = daily.editorial;
    const totalSec = daily.rides.reduce((s, r) => s + (r.movingSec || 0), 0);
    const totalDist = daily.rides.reduce((s, r) => s + (r.distanceKm || 0), 0);
    const totalTss = Math.round(daily.rides.reduce((s, r) => s + (r.tss || 0), 0));
    const totalKj = Math.round(daily.rides.reduce((s, r) => s + (r.workKj || 0), 0));
    const mainRide = [...daily.rides].sort((a, b) => (b.tss || 0) - (a.tss || 0))[0];
    const mainNp = mainRide ? Math.round(mainRide.npWatts || mainRide.avgWatts || 0) : 0;
    const shortDate = `${daily.date.slice(0, 4)} · ${daily.date.slice(5).replace('-', '.')}`;
    const prBlock = buildEarnedPrDisplay(ed, isEn, `FTP ${ed.ftp}W · ${ed.wKg.toFixed(2)} W/kg`);

    return {
      period,
      periodTitle: isEn ? `${shortDate} Daily Review` : `${shortDate} 单日训练战报`,
      displayName,
      personaTitle: isEn ? ed.riderTypeEn : ed.riderTypeZh,
      wKgLine: isEn
        ? `${ed.wKg.toFixed(2)} W/kg · Top ${(100 - ed.overallPercentile).toFixed(1)}%`
        : `${ed.wKg.toFixed(2)} W/kg · 超越 ${ed.overallPercentile.toFixed(1)}%`,
      rankLine: isEn ? ed.rankBadgeEn : ed.rankBadgeZh,
      highlightLine: isEn ? ed.posterHeadlineEn : ed.posterHeadlineZh,
      metrics: [
        {
          label: isEn ? 'Normalized Power' : '标准化功率',
          badge: mainRide ? `IF ${mainRide.intensityFactor.toFixed(2)}` : null,
          val: mainNp > 0 ? String(mainNp) : '—',
          unit: mainNp > 0 ? 'W' : '',
        },
        {
          label: isEn ? 'Time' : '运动时长',
          badge: totalDist > 0 ? `${totalDist.toFixed(1)} km` : null,
          val: (totalSec / 3600).toFixed(1),
          unit: 'h',
        },
        {
          label: isEn ? 'Training Load' : '训练负荷',
          badge: fmtFatShort(totalKj, isEn),
          val: String(totalTss),
          unit: 'TSS',
        },
      ],
      radarDimensions: ed.radarDimensions,
      radarPctLine: buildRadarPctLine(ed, isEn),
      rhythmTitle: isEn
        ? ed.chartTitleEn.includes('Zone')
          ? 'Power Zone Share'
          : 'Window Output %'
        : ed.chartTitleZh.includes('区间')
          ? '本场区间分布'
          : '本场窗口分布',
      rhythmHighlight: isEn ? ed.chartPeakEn : ed.chartPeakZh,
      bars: ed.bars,
      ...prBlock,
      records: ed.records.slice(0, 2),
      shareUrl,
      downloadSlug: `cyclinghub-${daily.date}`,
    };
  }

  return null;
}

export function buildPeriodicReviewCopyText(model: PeriodicPosterModel, isEn: boolean): string {
  const metricLine = model.metrics
    .map((m) => `${m.label} ${m.val}${m.unit ? ` ${m.unit}` : ''}`)
    .join(' · ');
  const lines = [
    isEn
      ? `${model.periodTitle} | ${model.displayName} (${model.personaTitle})`
      : `${model.periodTitle}｜${model.displayName}（${model.personaTitle}）`,
    metricLine,
  ];
  if (model.earnedPrTiles.length > 0) {
    lines.push(model.earnedPrTiles.map((t) => `${t.tag} ${t.val}`).join(' · '));
  }
  lines.push(model.highlightLine);
  lines.push('CyclingHub · hub.cycline.top');
  return lines.join('\n');
}

function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
  ctx.fill();
}

function drawRegularHexagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number
) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    const px = cx + Math.cos(angle) * radius;
    const py = cy + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const lines: string[] = [];
  let current = '';
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = current + ch;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
    } else {
      if (lines.length === maxLines - 1) {
        let trunc = current;
        while (trunc.length > 1 && ctx.measureText(`${trunc}…`).width > maxWidth) {
          trunc = trunc.slice(0, -1);
        }
        lines.push(`${trunc}…`);
        return lines;
      }
      lines.push(current);
      current = ch;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 2 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

/**
 * Pure synchronous HTML5 Canvas 2D poster renderer (dpr = 3, ~5ms, zero CDN/font hangs, real scannable QR).
 */
export function renderPeriodicReviewPosterPng(params: {
  model: PeriodicPosterModel;
  theme: 'light' | 'dark';
  isEn: boolean;
}): string | null {
  if (typeof document === 'undefined') return null;
  const { model, theme, isEn } = params;
  const dark = theme === 'dark';

  const W = 380;
  const padX = 24;
  const rightX = W - padX;
  const innerW = W - padX * 2;
  const sans = '"Inter", "MiSans", "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif';
  const display = '"Space Grotesk", "Inter", "MiSans", "PingFang SC", -apple-system, sans-serif';

  const bg = dark ? '#131417' : '#FFFFFF';
  const subtleBg = dark ? '#1B1D22' : '#FAF9F6';
  const fg = dark ? '#F4F4F0' : '#18181B';
  const sub = dark ? '#9CA3AF' : '#71717A';
  const muted = dark ? '#8A8F99' : '#8A8A93';
  const divider = dark ? '#23262D' : '#EFEFED';
  const gridStroke = dark ? '#2D313A' : '#E5E4DD';
  const zeroBar = dark ? '#23262D' : '#E5E4DD';
  const accent = dark ? '#E85A2A' : '#D94E1F';
  const radarFill = dark ? 'rgba(232, 90, 42, 0.18)' : 'rgba(217, 78, 31, 0.16)';
  const badgeBg = dark ? '#1F2229' : '#FCF2EE';

  const metricRowH = 44;
  const metricsH = model.metrics.length * metricRowH;
  const visualH = 128;
  const hasEarnedPrs = model.earnedPrTiles.length > 0;
  const prSectionH = hasEarnedPrs ? 14 + 22 + 64 : 0;
  const recordRowH = 20;
  const recordsH = model.records.length > 0 ? 14 + model.records.length * recordRowH + 10 : 0;
  const H = 24 + 46 + 14 + 62 + 16 + metricsH + 16 + visualH + prSectionH + 14 + recordsH + 12 + 50 + 20;

  const dpr = 3;
  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);

  ctx.fillStyle = bg;
  fillRoundRect(ctx, 0, 0, W, H, 20);

  let y = 24;

  // 1) Header
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = muted;
  ctx.font = `500 11px ${display}`;
  ctx.fillText(model.periodTitle, padX, y + 12);

  ctx.fillStyle = fg;
  ctx.font = `700 18px ${sans}`;
  ctx.fillText(truncateText(ctx, model.displayName, 185), padX, y + 36);

  ctx.font = `600 11px ${sans}`;
  const pillW = Math.ceil(ctx.measureText(model.personaTitle).width + 16);
  const pillH = 22;
  ctx.fillStyle = dark ? '#D94E1F' : '#18181B';
  fillRoundRect(ctx, rightX - pillW, y, pillW, pillH, 5);
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.fillText(model.personaTitle, rightX - pillW / 2, y + 15);

  ctx.textAlign = 'right';
  ctx.fillStyle = sub;
  ctx.font = `500 10.5px ${display}`;
  ctx.fillText(model.wKgLine, rightX, y + 38);

  y += 46 + 14;

  // 2) Editorial Brag Box
  const summaryH = 62;
  ctx.fillStyle = subtleBg;
  fillRoundRect(ctx, padX, y, innerW, summaryH, 12);

  ctx.textAlign = 'left';
  ctx.fillStyle = accent;
  ctx.font = `600 11px ${sans}`;
  ctx.fillText(truncateText(ctx, model.rankLine, innerW - 28), padX + 14, y + 20);

  ctx.fillStyle = fg;
  ctx.font = `500 11.5px ${sans}`;
  const hLines = wrapTextLines(ctx, model.highlightLine, innerW - 28, 2);
  hLines.forEach((line, i) => {
    ctx.fillText(line, padX + 14, y + 37 + i * 16);
  });

  y += summaryH + 16;

  // 3) Stacked Swiss Hero Metrics
  model.metrics.forEach((m, idx) => {
    const rowMidY = y + 24;
    ctx.textAlign = 'left';
    ctx.fillStyle = sub;
    ctx.font = `500 12px ${sans}`;
    ctx.fillText(m.label, padX, rowMidY);

    if (m.badge) {
      const lw = ctx.measureText(m.label).width;
      ctx.font = `600 10px ${sans}`;
      const bw = Math.ceil(ctx.measureText(m.badge).width + 12);
      const bx = padX + lw + 8;
      const by = rowMidY - 12.5;
      ctx.fillStyle = badgeBg;
      fillRoundRect(ctx, bx, by, bw, 17, 4);
      ctx.fillStyle = accent;
      ctx.textAlign = 'center';
      ctx.fillText(m.badge, bx + bw / 2, by + 12);
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = muted;
    ctx.font = `500 11.5px ${display}`;
    const unitW = m.unit ? ctx.measureText(m.unit).width : 0;
    if (m.unit) ctx.fillText(m.unit, rightX, rowMidY + 1);

    ctx.fillStyle = fg;
    ctx.font = `700 22px ${display}`;
    ctx.fillText(m.val, rightX - (unitW ? unitW + 4 : 0), rowMidY + 2);

    if (idx < model.metrics.length - 1) {
      ctx.fillStyle = divider;
      ctx.fillRect(padX, y + metricRowH - 1, innerW, 1);
    }
    y += metricRowH;
  });

  y += 16;

  // 4) Always-Shown Middle Visual: 6D Mini Radar (42%) + Monochrome Rhythm Bars (58%)
  const radarBoxW = 138;
  const visualGap = 12;
  const chartX = padX + radarBoxW + visualGap;
  const chartW = innerW - radarBoxW - visualGap;

  // Left: 6D Hexagon Mini Radar Card
  ctx.fillStyle = subtleBg;
  fillRoundRect(ctx, padX, y, radarBoxW, visualH, 12);

  const rCx = padX + radarBoxW / 2;
  const rCy = y + 53;
  const rOuter = 29;
  const dims = model.radarDimensions.slice(0, 6);

  // Two concentric light-gray regular hexagons + subtle spokes
  ctx.strokeStyle = gridStroke;
  ctx.lineWidth = 0.85;
  drawRegularHexagon(ctx, rCx, rCy, rOuter);
  ctx.stroke();
  drawRegularHexagon(ctx, rCx, rCy, rOuter * 0.55);
  ctx.stroke();

  ctx.lineWidth = 0.6;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    ctx.moveTo(rCx, rCy);
    ctx.lineTo(rCx + Math.cos(angle) * rOuter, rCy + Math.sin(angle) * rOuter);
  }
  ctx.stroke();

  if (dims.length === 6) {
    // Filled & stroked athlete ability polygon
    ctx.beginPath();
    dims.forEach((d, i) => {
      const ratio = Math.max(0.14, Math.min(1, (d.percentile || 0) / 100));
      const angle = (Math.PI / 3) * i - Math.PI / 2;
      const px = rCx + Math.cos(angle) * rOuter * ratio;
      const py = rCy + Math.sin(angle) * rOuter * ratio;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = radarFill;
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.75;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Compact vertex labels
    ctx.fillStyle = muted;
    ctx.font = `500 8.5px ${sans}`;
    dims.forEach((d, i) => {
      const angle = (Math.PI / 3) * i - Math.PI / 2;
      const lx = rCx + Math.cos(angle) * (rOuter + 10);
      const ly = rCy + Math.sin(angle) * (rOuter + 10);
      const lbl = formatPosterRadarShortLabel(d, isEn);
      if (i === 0) {
        ctx.textAlign = 'center';
        ctx.fillText(lbl, lx, ly + 1);
      } else if (i === 3) {
        ctx.textAlign = 'center';
        ctx.fillText(lbl, lx, ly + 6);
      } else if (i === 1 || i === 2) {
        ctx.textAlign = 'left';
        ctx.fillText(lbl, lx - 1, ly + 3);
      } else {
        ctx.textAlign = 'right';
        ctx.fillText(lbl, lx + 1, ly + 3);
      }
    });
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = accent;
  ctx.font = `600 10px ${display}`;
  ctx.fillText(truncateText(ctx, model.radarPctLine, radarBoxW - 14), rCx, y + visualH - 12);

  // Right: Monochrome Training Rhythm Bars
  ctx.textAlign = 'left';
  ctx.fillStyle = fg;
  ctx.font = `600 10.5px ${sans}`;
  ctx.fillText(truncateText(ctx, model.rhythmTitle, chartW), chartX, y + 14);

  const bars = model.bars;
  const barsBaselineY = y + 88;
  const barsMaxH = 56;
  const maxBarVal = Math.max(1, ...bars.map((b) => b.value || 0));
  if (bars.length > 0) {
    const gap = bars.length >= 10 ? 3.5 : 5.5;
    const slotW = (chartW - gap * (bars.length - 1)) / bars.length;
    const drawW = Math.min(bars.length >= 10 ? 11 : 18, slotW);
    bars.forEach((b, idx) => {
      const slotX = chartX + idx * (slotW + gap);
      const bx = slotX + (slotW - drawW) / 2;
      const isZero = !b.value || b.value <= 0;
      const bh = isZero ? 3 : Math.max(6, Math.round((b.value / maxBarVal) * barsMaxH));
      ctx.fillStyle = isZero ? zeroBar : b.peak ? accent : fg;
      fillRoundRect(ctx, bx, barsBaselineY - bh, drawW, bh, isZero ? 1.5 : 3);

      ctx.textAlign = 'center';
      ctx.fillStyle = b.peak ? accent : muted;
      ctx.font = `${b.peak ? 600 : 500} 8.5px ${display}`;
      ctx.fillText(formatPosterBarLabel(b.label), slotX + slotW / 2, barsBaselineY + 12);
    });
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = accent;
  ctx.font = `600 9.5px ${sans}`;
  ctx.fillText(truncateText(ctx, model.rhythmHighlight, chartW), chartX, y + visualH - 12);

  y += visualH;

  // 5) Conditional Earned PR Strip (ONLY rendered when genuinely earned PRs / 90d bests exist!)
  if (hasEarnedPrs) {
    y += 14;
    ctx.textAlign = 'left';
    ctx.fillStyle = fg;
    ctx.font = `600 11px ${sans}`;
    ctx.fillText(model.earnedPrSectionTitle, padX, y + 12);

    ctx.textAlign = 'right';
    ctx.fillStyle = sub;
    ctx.font = `500 10.5px ${display}`;
    ctx.fillText(model.earnedPrSectionMeta, rightX, y + 12);

    const tilesY = y + 22;
    const tileGap = 7;
    const count = model.earnedPrTiles.length;
    const tileW = (innerW - tileGap * (count - 1)) / count;
    const tileH = 64;

    model.earnedPrTiles.forEach((t, idx) => {
      const tx = padX + idx * (tileW + tileGap);
      ctx.fillStyle = subtleBg;
      fillRoundRect(ctx, tx, tilesY, tileW, tileH, 10);

      ctx.textAlign = 'left';
      ctx.fillStyle = t.highlight ? accent : sub;
      ctx.font = `600 9.5px ${display}`;
      ctx.fillText(truncateText(ctx, t.tag, tileW - 14), tx + 8, tilesY + 17);

      ctx.fillStyle = fg;
      ctx.font = `700 15.5px ${display}`;
      ctx.fillText(truncateText(ctx, t.val, tileW - 14), tx + 8, tilesY + 38);

      ctx.fillStyle = muted;
      ctx.font = `500 9.5px ${display}`;
      ctx.fillText(truncateText(ctx, t.sub, tileW - 14), tx + 8, tilesY + 54);
    });

    y += 22 + tileH;
  }

  y += 14;

  // 6) Top Signature Rides
  if (model.records.length > 0) {
    ctx.fillStyle = divider;
    ctx.fillRect(padX, y, innerW, 1);
    y += 14;
    model.records.forEach((r) => {
      const valText = r.valueText;
      ctx.font = `600 10.5px ${display}`;
      const valW = ctx.measureText(valText).width;
      ctx.textAlign = 'right';
      ctx.fillStyle = fg;
      ctx.fillText(valText, rightX, y + 11);

      ctx.textAlign = 'left';
      ctx.fillStyle = sub;
      ctx.font = `500 10.5px ${sans}`;
      const leftStr = isEn ? `${r.labelEn} · ${r.subEn}` : `${r.labelZh} · ${r.subZh}`;
      ctx.fillText(truncateText(ctx, leftStr, innerW - valW - 10), padX, y + 11);
      y += recordRowH;
    });
    y += 10;
  }

  // 7) Footer + Real Scannable QR Code
  ctx.fillStyle = divider;
  ctx.fillRect(padX, y, innerW, 1);
  y += 12;

  ctx.textAlign = 'left';
  ctx.fillStyle = fg;
  ctx.font = `700 12px ${display}`;
  ctx.fillText('CyclingHub', padX, y + 17);
  ctx.fillStyle = muted;
  ctx.font = `500 11px ${display}`;
  ctx.fillText('hub.cycline.top', padX, y + 33);

  try {
    const qr = encodeQrMatrix(model.shareUrl);
    const qrOuter = 44;
    const qrQuiet = 3;
    const qrX = rightX - qrOuter;
    const qrY = y - 1;
    ctx.fillStyle = '#FFFFFF';
    fillRoundRect(ctx, qrX, qrY, qrOuter, qrOuter, 6);
    const innerSize = qrOuter - qrQuiet * 2;
    const mod = innerSize / qr.size;
    ctx.fillStyle = '#18181B';
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r][c] === 1) {
          ctx.fillRect(qrX + qrQuiet + c * mod, qrY + qrQuiet + r * mod, mod + 0.08, mod + 0.08);
        }
      }
    }
  } catch {
    // non-fatal QR fallback
  }

  try {
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}
