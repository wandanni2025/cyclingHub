import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ActivityRecord, AthleteProfile, RiderPersonaPreview } from '../types';
import { translateRiderType, useI18n } from '../i18n';
import { analytics } from '../services/analytics';
import {
  safeCloseDialog,
  safeShowModal,
  useDialogCompatOutsideDismiss,
} from '../utils/dialogCompat';

interface AnnualShareModalProps {
  open: boolean;
  todayYmd: string;
  profile: AthleteProfile;
  annualActivities: ActivityRecord[];
  annualVolume?: { count: number; hours: number; distKm: number; elevM: number } | null;
  riderPersona?: RiderPersonaPreview | null;
  onClose: () => void;
}

interface AnnualStatsModel {
  count: number;
  hours: string;
  distKm: number;
  elevM: number;
  totalKj: number;
  everests: string | null;
  wKg: string;
  monthBuckets: Array<{ ym: string; label: string; sec: number }>;
  maxMonthSec: number;
  periodLabel: string;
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

/**
 * Pure synchronous HTML5 Canvas 2D poster renderer (~3ms, 0 network requests, never hangs on external CDN @font-face crawling).
 */
function renderAnnualCardToPng(params: {
  isDark: boolean;
  isEn: boolean;
  cleanDisplayName: string;
  personaTitle: string | null;
  ftp: number;
  stats: AnnualStatsModel;
}): string | null {
  if (typeof document === 'undefined') return null;
  const W = 380;
  const H = 436;
  const dpr = 3;
  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);

  const { isDark, isEn, cleanDisplayName, personaTitle, ftp, stats } = params;
  const sans = '"Inter", "MiSans", "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif';
  const display = '"Space Grotesk", "Inter", "MiSans", "PingFang SC", -apple-system, sans-serif';

  const bg = isDark ? '#131417' : '#F8F7F4';
  const fg = isDark ? '#F4F4F0' : '#18181B';
  const sub = isDark ? '#9CA3AF' : '#71717A';
  const muted = isDark ? '#8A8F99' : '#8A8A93';
  const line = isDark ? '#23262D' : '#E6E5DF';
  const accent = isDark ? '#E85A2A' : '#D94E1F';

  // Background
  ctx.fillStyle = bg;
  fillRoundRect(ctx, 0, 0, W, H, 18);

  const padX = 26;
  const rightX = W - padX;

  // Top left: Period + Display Name
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = muted;
  ctx.font = `500 10.5px ${display}`;
  ctx.fillText(stats.periodLabel, padX, 36);

  ctx.fillStyle = fg;
  ctx.font = `700 19px ${sans}`;
  const maxNameW = personaTitle ? 190 : 230;
  let drawName = cleanDisplayName;
  while (drawName.length > 2 && ctx.measureText(drawName).width > maxNameW) {
    drawName = `${drawName.slice(0, -2)}…`;
  }
  ctx.fillText(drawName, padX, 61);

  // Top right: Persona pill + W/kg
  if (personaTitle) {
    ctx.font = `600 11px ${sans}`;
    const pillPadX = 8;
    const pillW = Math.ceil(ctx.measureText(personaTitle).width + pillPadX * 2);
    const pillH = 21;
    const pillX = rightX - pillW;
    const pillY = 23;
    ctx.fillStyle = isDark ? accent : '#18181B';
    fillRoundRect(ctx, pillX, pillY, pillW, pillH, 5);
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.fillText(personaTitle, pillX + pillW / 2, pillY + 14.5);
  }
  ctx.textAlign = 'right';
  ctx.fillStyle = sub;
  ctx.font = `500 11.5px ${display}`;
  ctx.fillText(`${stats.wKg} W/kg · ${ftp}W`, rightX, 61);

  // Helper to draw each hero metric row
  const drawMetricRow = (
    yBase: number,
    label: string,
    val: string,
    unit: string,
    valSize: number,
    badge?: string | null
  ) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = sub;
    ctx.font = `500 12.5px ${sans}`;
    ctx.fillText(label, padX, yBase - 3);

    if (badge) {
      const labelW = ctx.measureText(label).width;
      ctx.font = `600 10px ${sans}`;
      const bPad = 6;
      const bw = Math.ceil(ctx.measureText(badge).width + bPad * 2);
      const bx = padX + labelW + 8;
      const by = yBase - 16.5;
      ctx.fillStyle = isDark ? '#1F2229' : '#EFECE6';
      fillRoundRect(ctx, bx, by, bw, 18, 4);
      ctx.fillStyle = accent;
      ctx.textAlign = 'center';
      ctx.fillText(badge, bx + bw / 2, by + 12.5);
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = muted;
    ctx.font = `500 12.5px ${display}`;
    const unitW = ctx.measureText(unit).width;
    ctx.fillText(unit, rightX, yBase);

    ctx.fillStyle = fg;
    ctx.font = `700 ${valSize}px ${display}`;
    ctx.fillText(val, rightX - unitW - 4, yBase);
  };

  drawMetricRow(
    126,
    isEn ? 'Riding Time' : '运动时长',
    stats.hours,
    'h',
    34
  );

  ctx.fillStyle = line;
  ctx.fillRect(padX, 146, W - padX * 2, 1);

  drawMetricRow(
    194,
    isEn ? 'Distance' : '骑行距离',
    stats.distKm.toLocaleString(),
    'km',
    30
  );

  ctx.fillStyle = line;
  ctx.fillRect(padX, 214, W - padX * 2, 1);

  const everestBadge = stats.everests
    ? isEn
      ? `${stats.everests}× Everest`
      : `≈ ${stats.everests} 座珠峰`
    : null;
  drawMetricRow(
    262,
    isEn ? 'Elevation' : '累计爬升',
    stats.elevM.toLocaleString(),
    'm',
    30,
    everestBadge
  );

  // 12-Month Rhythm Bars
  const chartTop = 298;
  const chartH = 48;
  const gap = 6;
  const totalChartW = W - padX * 2;
  const barW = (totalChartW - gap * 11) / 12;

  stats.monthBuckets.forEach((b, idx) => {
    const ratio = b.sec > 0 ? Math.max(0.14, b.sec / stats.maxMonthSec) : 0.06;
    const bh = Math.round(chartH * ratio);
    const bx = padX + idx * (barW + gap);
    const by = chartTop + (chartH - bh);
    ctx.fillStyle = b.sec > 0 ? accent : isDark ? '#22252C' : '#E5E4DD';
    fillRoundRect(ctx, bx, by, barW, bh, 3);

    ctx.fillStyle = isDark ? '#6B7280' : '#A1A1AA';
    ctx.font = `500 9.5px ${display}`;
    ctx.textAlign = 'center';
    ctx.fillText(b.label, bx + barW / 2, chartTop + chartH + 15);
  });

  // Footer
  const footerLineY = 386;
  ctx.fillStyle = line;
  ctx.fillRect(padX, footerLineY, W - padX * 2, 1);

  ctx.fillStyle = muted;
  ctx.font = `500 11px ${sans}`;
  ctx.textAlign = 'left';
  const leftFooter = isEn
    ? `${stats.count} rides · ${stats.totalKj.toLocaleString()} kJ`
    : `${stats.count} 场骑行 · ${stats.totalKj.toLocaleString()} kJ`;
  ctx.fillText(leftFooter, padX, 410);

  ctx.textAlign = 'right';
  ctx.font = `600 11px ${display}`;
  ctx.fillText('hub.cycline.top', rightX, 410);

  try {
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export function AnnualShareModal({
  open,
  todayYmd,
  profile,
  annualActivities,
  annualVolume = null,
  riderPersona = null,
  onClose,
}: AnnualShareModalProps) {
  const { locale, isEn, pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [copied, setCopied] = useState(false);
  const [wechatHint, setWechatHint] = useState(false);

  useDialogCompatOutsideDismiss(dialogRef, open, onClose);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      setCopied(false);
      setWechatHint(false);
      safeShowModal(el);
    } else {
      safeCloseDialog(el);
    }
  }, [open]);

  const stats = useMemo<AnnualStatsModel>(() => {
    const useServerTotals = Boolean(
      annualVolume && annualVolume.count > annualActivities.length
    );
    const count = useServerTotals ? annualVolume!.count : annualActivities.length;
    const totalSec = annualActivities.reduce((s, a) => s + (a.movingSec || 0), 0);
    const hours = useServerTotals
      ? annualVolume!.hours.toFixed(1)
      : (totalSec / 3600).toFixed(1);
    const distKm = useServerTotals
      ? annualVolume!.distKm
      : Math.round(annualActivities.reduce((s, a) => s + (a.distanceKm || 0), 0));
    const elevM = useServerTotals
      ? annualVolume!.elevM
      : Math.round(annualActivities.reduce((s, a) => s + (a.elevationM || 0), 0));
    const totalKj = Math.round(annualActivities.reduce((s, a) => s + (a.workKj || 0), 0));
    const everests = elevM >= 4400 ? (elevM / 8848.86).toFixed(1) : null;
    const wKg = ((Number(profile.ftp) || 200) / Math.max(40, Number(profile.weightKg) || 65)).toFixed(2);

    const [ty, tm] = todayYmd.slice(0, 7).split('-').map(Number);
    const monthBuckets: Array<{ ym: string; label: string; sec: number }> = [];
    for (let i = 11; i >= 0; i--) {
      const dt = new Date(Date.UTC(ty || 2026, (tm || 12) - 1 - i, 1));
      const y = dt.getUTCFullYear();
      const m = dt.getUTCMonth() + 1;
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      monthBuckets.push({ ym, label: `${m}`, sec: 0 });
    }
    const bucketMap = new Map(monthBuckets.map((b) => [b.ym, b]));
    for (const a of annualActivities) {
      const ym = (a.date || '').slice(0, 7);
      const hit = bucketMap.get(ym);
      if (hit) hit.sec += a.movingSec || 0;
    }
    const maxMonthSec = Math.max(3600, ...monthBuckets.map((b) => b.sec));
    const startYm = monthBuckets[0]?.ym.replace('-', '.') || '';
    const endYm = monthBuckets[monthBuckets.length - 1]?.ym.replace('-', '.') || '';

    return {
      count,
      hours,
      distKm,
      elevM,
      totalKj,
      everests,
      wKg,
      monthBuckets,
      maxMonthSec,
      periodLabel: `${startYm} — ${endYm}`,
    };
  }, [annualActivities, annualVolume, profile.ftp, profile.weightKg, todayYmd]);

  const personaTitle = riderPersona
    ? translateRiderType(riderPersona.riderType, riderPersona.riderTypeEn, locale)
    : null;
  const cleanDisplayName =
    (profile.nickname || '')
      .replace(/[（(][^）)]*[）)]/g, '')
      .trim() || profile.nickname;

  const isDark = theme === 'dark';

  const pngUrl = useMemo(() => {
    if (!open) return null;
    return renderAnnualCardToPng({
      isDark,
      isEn,
      cleanDisplayName,
      personaTitle,
      ftp: profile.ftp,
      stats,
    });
  }, [cleanDisplayName, isDark, isEn, open, personaTitle, profile.ftp, stats]);

  const handleSaveImage = async () => {
    const dataUrl =
      pngUrl ||
      renderAnnualCardToPng({
        isDark,
        isEn,
        cleanDisplayName,
        personaTitle,
        ftp: profile.ftp,
        stats,
      });
    if (!dataUrl) return;

    analytics.track('annual_poster_export', {
      theme,
      hours: Number(stats.hours),
      distKm: stats.distKm,
    });

    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    const isWeChat = /MicroMessenger/i.test(ua);
    const isCoarseTouch =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(hover: none) and (pointer: coarse)').matches;
    if (isCoarseTouch && typeof navigator !== 'undefined' && 'share' in navigator && !isWeChat) {
      try {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const file = new File([blob], `cyclinghub-${todayYmd}.png`, { type: 'image/png' });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: 'CyclingHub' });
          return;
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }
    }

    if (isWeChat) {
      setWechatHint(true);
      return;
    }

    const link = document.createElement('a');
    link.download = `cyclinghub-${todayYmd}.png`;
    link.href = dataUrl;
    link.click();
  };

  const handleCopyText = async () => {
    const line = isEn
      ? `Past year on the bike: Time ${stats.hours}h · Distance ${stats.distKm.toLocaleString()} km · Elevation ${stats.elevM.toLocaleString()}m (${stats.count} rides)${personaTitle ? ` · ${personaTitle}` : ''} — hub.cycline.top`
      : `近一年骑行：运动时长 ${stats.hours}h · 距离 ${stats.distKm.toLocaleString()} km · 爬升 ${stats.elevM.toLocaleString()}m（${stats.count} 场）${personaTitle ? ` · ${personaTitle}` : ''} — hub.cycline.top`;
    try {
      await navigator.clipboard.writeText(line);
      setCopied(true);
      analytics.track('annual_text_copy', { hours: Number(stats.hours) });
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="m-auto w-[calc(100%-1.5rem)] max-w-[420px] rounded-[24px] bg-white p-0 text-[#18181B] shadow-2xl backdrop:bg-black/40"
    >
      <div className="p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id={titleId} className="text-sm font-semibold text-[#18181B]">
            {pick('近一年骑行卡', '12-Month Riding Card')}
          </h2>
          <div className="flex items-center gap-2">
            <div className="segmented-track inline-flex rounded-lg p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  isDark ? 'segmented-btn-active' : 'text-[#71717A]'
                }`}
              >
                {pick('深色', 'Dark')}
              </button>
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  !isDark ? 'segmented-btn-active' : 'text-[#71717A]'
                }`}
              >
                {pick('浅色', 'Light')}
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={pick('关闭', 'Close')}
              className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="relative rounded-[18px] overflow-hidden">
          {pngUrl ? (
            <img
              src={pngUrl}
              alt={pick('近一年骑行卡', '12-Month Riding Card')}
              onContextMenu={() => {
                analytics.track('annual_poster_longpress', { theme });
              }}
              style={{
                WebkitTouchCallout: 'default',
                WebkitUserSelect: 'none',
                userSelect: 'none',
              }}
              className="w-full h-auto block rounded-[18px] pointer-events-auto"
            />
          ) : null}
        </div>

        {wechatHint && (
          <div className="rounded-xl bg-[#F7F7F5] px-3 py-2 text-xs text-[#52525B]">
            {pick('微信内请直接长按上方图片保存或发送给朋友', 'Long-press the card image above to save or share in WeChat')}
          </div>
        )}

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleCopyText}
            className="btn-surface h-9 px-3.5 rounded-xl text-xs font-medium"
          >
            {copied ? pick('✓ 已复制', '✓ Copied') : pick('复制文案', 'Copy Text')}
          </button>
          <button
            type="button"
            onClick={handleSaveImage}
            className="btn-primary h-9 px-4 rounded-xl text-xs font-medium"
          >
            {pick('分享 / 保存海报', 'Share / Save Card')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
