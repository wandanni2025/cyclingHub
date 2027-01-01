import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { PoweredByStravaBadge, ViewOnStravaLink } from './StravaBrand';
import { STIMULUS_LABELS_I18N, translateBlockKind, useI18n, type Locale } from '../i18n';
import type { ActivityRecord, AthleteProfile, CoachBrainState, StreamPreviewPoint, Zone } from '../types';
import { ZONE_COLORS, formatDuration, getZone, getZoneLabel } from '../types';
import { detectRideExecutionWins } from '../utils/rideWinsEngine';

interface ActivityDetailModalProps {
  activity: ActivityRecord;
  allActivities?: ActivityRecord[];
  profile: AthleteProfile;
  stravaConnected?: boolean;
  onClose: () => void;
  onActivityUpdated: (updated: ActivityRecord) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onNutritionChanged?: () => void;
  onGoNutrition: () => void;
  onJumpWorkoutsByTags: (tags: string[]) => void;
}

function getOriginLabel(provider: ActivityRecord['originProvider'], locale: Locale): string {
  const map: Record<ActivityRecord['originProvider'], { zh: string; en: string }> = {
    icu_garmin: { zh: 'Garmin · ICU', en: 'Garmin · ICU' },
    icu_coros: { zh: 'COROS · ICU', en: 'COROS · ICU' },
    icu_wahoo: { zh: 'Wahoo · ICU', en: 'Wahoo · ICU' },
    icu_zwift: { zh: 'Zwift · ICU', en: 'Zwift · ICU' },
    fit_upload: { zh: '.FIT 原文件', en: '.FIT File' },
    direct_api: { zh: '官方直连', en: 'Direct API' },
    strava: { zh: 'Strava', en: 'Strava' },
    demo_seed: { zh: '示例数据', en: 'Sample Data' },
  };
  return map[provider]?.[locale] || provider;
}

const CP_DURATIONS: Array<{ key: string; zh: string; en: string }> = [
  { key: '5', zh: '5 秒', en: '5s' },
  { key: '15', zh: '15 秒', en: '15s' },
  { key: '30', zh: '30 秒', en: '30s' },
  { key: '60', zh: '1 分钟', en: '1m' },
  { key: '180', zh: '3 分钟', en: '3m' },
  { key: '300', zh: '5 分钟', en: '5m' },
  { key: '600', zh: '10 分钟', en: '10m' },
  { key: '1200', zh: '20 分钟', en: '20m' },
  { key: '3600', zh: '60 分钟', en: '60m' },
];

const PLACEMENT_LABEL: Record<'fresh' | 'mid' | 'late', { zh: string; en: string }> = {
  fresh: { zh: '前程', en: 'Early' },
  mid: { zh: '中程', en: 'Mid' },
  late: { zh: '后程', en: 'Late' },
};

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function RideStreamChart({
  points,
  ftp,
  showHr,
  showAlt,
}: {
  points: StreamPreviewPoint[];
  ftp: number;
  showHr: boolean;
  showAlt: boolean;
}) {
  const { pick } = useI18n();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chart = useMemo(() => {
    if (!points.length) return null;
    const W = 720;
    const H = 190;
    const padL = 38;
    const padR = 14;
    const padT = 14;
    const padB = 24;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const maxT = Math.max(1, points[points.length - 1].t);
    const maxW = Math.max(ftp * 1.35, ...points.map((p) => p.w), 120);
    const hrs = points.map((p) => p.hr).filter((h): h is number => typeof h === 'number' && h > 40);
    const hasHr = hrs.length >= 5;
    const minHr = hasHr ? Math.max(60, Math.min(...hrs) - 10) : 80;
    const maxHr = hasHr ? Math.min(220, Math.max(...hrs) + 8) : 190;

    const alts = points.map((p) => p.alt).filter((a): a is number => typeof a === 'number');
    const hasAlt = alts.length >= 5 && Math.max(...alts) - Math.min(...alts) >= 12;
    const minAlt = hasAlt ? Math.min(...alts) : 0;
    const maxAlt = hasAlt ? Math.max(...alts) : 100;

    const xOf = (t: number) => padL + (t / maxT) * innerW;
    const yW = (w: number) => padT + innerH - (Math.min(maxW, Math.max(0, w)) / maxW) * innerH;
    const yHr = (hr: number) =>
      padT + innerH - ((Math.min(maxHr, Math.max(minHr, hr)) - minHr) / Math.max(1, maxHr - minHr)) * innerH;
    const yAlt = (alt: number) =>
      padT + innerH - ((alt - minAlt) / Math.max(1, maxAlt - minAlt)) * (innerH * 0.72);

    const hasPower = points.some((p) => p.w > 10);
    const powerPath = hasPower
      ? points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yW(p.w).toFixed(1)}`).join(' ')
      : '';
    const powerArea = hasPower
      ? `${powerPath} L${xOf(points[points.length - 1].t).toFixed(1)},${(padT + innerH).toFixed(1)} L${xOf(points[0].t).toFixed(1)},${(padT + innerH).toFixed(1)} Z`
      : '';

    const hrPts = hasHr
      ? points.filter((p): p is StreamPreviewPoint & { hr: number } => typeof p.hr === 'number' && p.hr > 40)
      : [];
    const hrPath =
      hrPts.length >= 2
        ? hrPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yHr(p.hr).toFixed(1)}`).join(' ')
        : '';

    const altPts = hasAlt
      ? points.filter((p): p is StreamPreviewPoint & { alt: number } => typeof p.alt === 'number')
      : [];
    const altArea =
      altPts.length >= 2
        ? `${altPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yAlt(p.alt).toFixed(1)}`).join(' ')} L${xOf(altPts[altPts.length - 1].t).toFixed(1)},${(padT + innerH).toFixed(1)} L${xOf(altPts[0].t).toFixed(1)},${(padT + innerH).toFixed(1)} Z`
        : '';

    const ftpY = yW(ftp);
    const xTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
      x: padL + frac * innerW,
      label: fmtClock(maxT * frac),
    }));
    const yTicks = hasPower
      ? [0, Math.round(maxW * 0.5), Math.round(maxW)].map((val) => ({ y: yW(val), label: `${val}W` }))
      : hasHr
        ? [Math.round(minHr), Math.round((minHr + maxHr) / 2), Math.round(maxHr)].map((val) => ({
            y: yHr(val),
            label: `${val}`,
          }))
        : [];

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      maxT,
      hasPower,
      hasHr,
      hasAlt,
      powerPath,
      powerArea,
      hrPath,
      altArea,
      ftpY,
      xOf,
      yW,
      yHr,
      xTicks,
      yTicks,
    };
  }, [points, ftp]);

  if (!chart) return null;

  const hoverPt = hoverIdx !== null ? points[hoverIdx] : null;
  const hoverZone = hoverPt && hoverPt.w > 0 ? getZone(hoverPt.w / Math.max(80, ftp)) : null;

  return (
    <div className="space-y-2">
      <div className="relative select-none">
        <svg
          viewBox={`0 0 ${chart.W} ${chart.H}`}
          className="w-full h-auto block"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * chart.W;
            const frac = Math.max(0, Math.min(1, (relX - chart.padL) / chart.innerW));
            const idx = Math.round(frac * (points.length - 1));
            setHoverIdx(idx);
          }}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Horizontal guide lines & Y ticks */}
          {chart.yTicks.map((tk, i) => (
            <g key={i}>
              <line
                x1={chart.padL}
                y1={tk.y}
                x2={chart.W - chart.padR}
                y2={tk.y}
                stroke="#EFECE6"
                strokeWidth={0.8}
              />
              <text x={chart.padL - 5} y={tk.y + 3} textAnchor="end" fontSize="9" fill="#8C9099">
                {tk.label}
              </text>
            </g>
          ))}

          {/* Elevation backdrop */}
          {showAlt && chart.hasAlt && chart.altArea && (
            <path d={chart.altArea} fill="#E6E4DC" fillOpacity={0.55} />
          )}

          {/* FTP dashed reference */}
          {chart.hasPower && (
            <g>
              <line
                x1={chart.padL}
                y1={chart.ftpY}
                x2={chart.W - chart.padR}
                y2={chart.ftpY}
                stroke="#111214"
                strokeOpacity={0.35}
                strokeDasharray="4 3"
                strokeWidth={1}
              />
              <text
                x={chart.W - chart.padR - 2}
                y={Math.max(chart.padT + 9, chart.ftpY - 3)}
                textAnchor="end"
                fontSize="8.5"
                fill="#5E626B"
              >
                FTP {ftp}W
              </text>
            </g>
          )}

          {/* Power area + line */}
          {chart.hasPower && (
            <>
              <path d={chart.powerArea} fill="#D94E1F" fillOpacity={0.14} />
              <path
                d={chart.powerPath}
                fill="none"
                stroke="#D94E1F"
                strokeWidth={1.6}
                strokeLinejoin="round"
              />
            </>
          )}

          {/* Heart rate line */}
          {showHr && chart.hasHr && chart.hrPath && (
            <path
              d={chart.hrPath}
              fill="none"
              stroke="#B42318"
              strokeOpacity={0.65}
              strokeWidth={1.2}
              strokeLinejoin="round"
            />
          )}

          {/* X-axis timestamps */}
          {chart.xTicks.map((tk, i) => (
            <text
              key={i}
              x={tk.x}
              y={chart.H - 6}
              textAnchor={i === 0 ? 'start' : i === chart.xTicks.length - 1 ? 'end' : 'middle'}
              fontSize="9"
              fill="#8C9099"
            >
              {tk.label}
            </text>
          ))}

          {/* Interactive crosshair */}
          {hoverPt && (
            <g>
              <line
                x1={chart.xOf(hoverPt.t)}
                y1={chart.padT}
                x2={chart.xOf(hoverPt.t)}
                y2={chart.padT + chart.innerH}
                stroke="#111214"
                strokeOpacity={0.35}
                strokeWidth={1}
              />
              {chart.hasPower && (
                <circle
                  cx={chart.xOf(hoverPt.t)}
                  cy={chart.yW(hoverPt.w)}
                  r={3.5}
                  fill={hoverZone ? ZONE_COLORS[hoverZone] : '#D94E1F'}
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
              )}
              {showHr && chart.hasHr && typeof hoverPt.hr === 'number' && hoverPt.hr > 40 && (
                <circle
                  cx={chart.xOf(hoverPt.t)}
                  cy={chart.yHr(hoverPt.hr)}
                  r={3}
                  fill="#B42318"
                  stroke="#FFFFFF"
                  strokeWidth={1.2}
                />
              )}
            </g>
          )}
        </svg>
      </div>

      {/* Hover readout bar (stable height, zero layout shift) */}
      <div className="flex items-center justify-between text-[11px] text-[#5E626B] num-tabular px-1">
        {hoverPt ? (
          <div className="flex items-center gap-3 flex-wrap">
            <span className="font-semibold text-[#111214]">{fmtClock(hoverPt.t)}</span>
            {chart.hasPower && (
              <span>
                {pick('功率 ', 'Power ')}
                <strong className="text-[#D94E1F]">{hoverPt.w}W</strong> ({Math.round((hoverPt.w / Math.max(80, ftp)) * 100)}% FTP
                {hoverZone ? ` · ${hoverZone}` : ''})
              </span>
            )}
            {typeof hoverPt.hr === 'number' && hoverPt.hr > 40 && (
              <span>
                {pick('心率 ', 'HR ')}
                <strong className="text-[#B42318]">{hoverPt.hr} bpm</strong>
              </span>
            )}
            {typeof hoverPt.alt === 'number' && (
              <span>{pick(`海拔 ${hoverPt.alt} m`, `Elev ${hoverPt.alt} m`)}</span>
            )}
          </div>
        ) : (
          <span className="text-[#8C9099]">
            {pick(
              '鼠标滑过曲线查看逐段功率、心率与海拔读数',
              'Hover over the chart to inspect power, heart rate, and elevation'
            )}
          </span>
        )}
      </div>
    </div>
  );
}

export function ActivityDetailModal({
  activity: initialActivity,
  allActivities,
  profile,
  stravaConnected = false,
  onClose,
  onActivityUpdated,
  onBrainUpdated,
  onNutritionChanged,
  onGoNutrition,
  onJumpWorkoutsByTags,
}: ActivityDetailModalProps) {
  const { locale, isEn, pick } = useI18n();
  const [act, setAct] = useState<ActivityRecord>(initialActivity);
  const [loadingStream, setLoadingStream] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [showHr, setShowHr] = useState(true);
  const [showAlt, setShowAlt] = useState(true);
  const [savingFeel, setSavingFeel] = useState(false);
  const [feelFeedback, setFeelFeedback] = useState<string | null>(null);
  const manualRpeActIdRef = useRef<string | null>(null);
  const [sodiumLogged, setSodiumLogged] = useState(false);
  const [togglingSodium, setTogglingSodium] = useState(false);
  const [sodiumError, setSodiumError] = useState<string | null>(null);
  const [writingStrava, setWritingStrava] = useState(false);
  const [stravaWriteToast, setStravaWriteToast] = useState<{ ok: boolean; text: string } | null>(null);

  const needsSodium = act.movingSec >= 55 * 60 || act.workKj >= 500;

  useEffect(() => {
    setSodiumLogged(false);
    setSodiumError(null);
    if (!needsSodium) return;
    let active = true;
    apiClient
      .getNutritionDay(act.date)
      .then((res) => {
        if (!active) return;
        const hasSodium = (res.dashboard.micronutrients || []).some((m) => m.key === 'sodium');
        setSodiumLogged(hasSodium);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [act.id, act.date, needsSodium]);

  const handleQuickSodiumToggle = async () => {
    if (togglingSodium) return;
    setTogglingSodium(true);
    setSodiumError(null);
    try {
      const res = await apiClient.toggleNutritionMicronutrient({
        date: act.date,
        key: 'sodium',
      });
      setSodiumLogged(Boolean(res.added));
      if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
      onNutritionChanged?.();
      analytics.track('activity_quick_sodium_toggle', {
        activityId: act.id,
        date: act.date,
        added: Boolean(res.added),
        movingMin: Math.round(act.movingSec / 60),
        workKj: Math.round(act.workKj),
      });
    } catch (err: any) {
      setSodiumError(err?.message || pick('记录补钠失败', 'Failed to log sodium'));
    } finally {
      setTogglingSodium(false);
    }
  };

  const isCurrentReview = (a: ActivityRecord) => Boolean(a.aiReview && (a.aiReviewVersion || 1) >= 2);
  const [review, setReview] = useState<string>(isCurrentReview(initialActivity) ? initialActivity.aiReview || '' : '');
  const [loadingReview, setLoadingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  useEffect(() => {
    setAct(initialActivity);
    setReview(isCurrentReview(initialActivity) ? initialActivity.aiReview || '' : '');
    setStreamError(null);
    setReviewError(null);

    const needsDetail =
      !(initialActivity.streamPreview && initialActivity.streamPreview.length >= 10) ||
      (initialActivity.avgWatts > 20 && !initialActivity.zoneSeconds) ||
      (initialActivity.movingSec >= 1200 &&
        initialActivity.avgWatts > 40 &&
        (!initialActivity.workBlocks || initialActivity.workBlocks.length === 0));

    if (needsDetail) {
      let active = true;
      setLoadingStream(true);
      apiClient
        .getActivityDetail(initialActivity.id, false)
        .then((res) => {
          if (!active) return;
          setAct(res.activity);
          if (isCurrentReview(res.activity)) {
            setReview(res.activity.aiReview || '');
          } else if (res.activity.aiReview) {
            // Silently upgrade legacy verbose v1 review to concise v2
            setReview('');
            setLoadingReview(true);
            apiClient
              .getActivityAiReview(res.activity.id, true)
              .then((r) => {
                if (!active) return;
                setReview(r.review);
                setAct(r.activity);
                onActivityUpdated(r.activity);
              })
              .catch(() => {
                if (active) setReview(res.activity.aiReview || '');
              })
              .finally(() => {
                if (active) setLoadingReview(false);
              });
          }
          onActivityUpdated(res.activity);
        })
        .catch((err: any) => {
          if (active) setStreamError(err.message);
        })
        .finally(() => {
          if (active) setLoadingStream(false);
        });
      return () => {
        active = false;
      };
    } else if (initialActivity.aiReview && !isCurrentReview(initialActivity)) {
      let active = true;
      setLoadingReview(true);
      apiClient
        .getActivityAiReview(initialActivity.id, true)
        .then((r) => {
          if (!active) return;
          setReview(r.review);
          setAct(r.activity);
          onActivityUpdated(r.activity);
        })
        .catch(() => {
          if (active) setReview(initialActivity.aiReview || '');
        })
        .finally(() => {
          if (active) setLoadingReview(false);
        });
      return () => {
        active = false;
      };
    }
  }, [initialActivity.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleCheckinFeel = async (
    feel?: 'fresh' | 'normal' | 'heavy' | null,
    rpeOverride?: number | null,
    opts?: { isManualRpe?: boolean }
  ) => {
    if (savingFeel) return;
    if (opts?.isManualRpe) {
      manualRpeActIdRef.current = act.id;
    }
    const existingValidRpe =
      typeof act.rpe === 'number' && Number.isFinite(act.rpe) && act.rpe >= 1 && act.rpe <= 10
        ? act.rpe
        : null;
    // Decoupled contract:
    // - Changing subjectiveFeel preserves any existing/manually selected RPE (defaults only when rpe == null).
    // - Changing RPE never derives or overwrites subjectiveFeel.
    const nextRpe = opts?.isManualRpe
      ? rpeOverride ?? undefined
      : existingValidRpe !== null || manualRpeActIdRef.current === act.id
        ? existingValidRpe ?? undefined
        : undefined;
    setSavingFeel(true);
    try {
      const res = await apiClient.checkinActivityFeel({
        activityId: act.id,
        ...(feel ? { subjectiveFeel: feel } : {}),
        ...(nextRpe !== undefined ? { rpe: nextRpe } : {}),
      });
      analytics.track('activity_feel_checkin', {
        surface: 'activity_modal',
        subjectiveFeel: res.activity.subjectiveFeel ?? null,
        rpe: res.activity.rpe ?? null,
      });
      setAct(res.activity);
      onActivityUpdated(res.activity);
      if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
      setFeelFeedback(res.coachingEcho);
    } catch (err: any) {
      setFeelFeedback(err?.message || pick('记录体感失败', 'Failed to save check-in'));
    } finally {
      setSavingFeel(false);
    }
  };

  const handlePushStravaWriteback = async () => {
    if (writingStrava) return;
    setWritingStrava(true);
    setStravaWriteToast(null);
    try {
      const res = await apiClient.executeStravaWriteback(act.id, undefined, true);
      analytics.track('strava_writeback_execute', {
        surface: 'activity_modal',
        changed: res.changed,
      });
      setAct((prev) => ({ ...prev, writebackStatus: 'written', writebackHash: res.payloadHash }));
      setStravaWriteToast({
        ok: true,
        text: res.changed
          ? pick('已附执行摘要写回 Strava 简介 ✓', 'Updated Strava description with load summary ✓')
          : pick('Strava 简报已是最新 ✓', 'Strava description is already up to date ✓'),
      });
    } catch (err: any) {
      setStravaWriteToast({
        ok: false,
        text: err?.message || pick('写回 Strava 失败', 'Strava writeback failed'),
      });
    } finally {
      setWritingStrava(false);
    }
  };

  const handleGenerateReview = async (force = false) => {
    analytics.track('activity_ai_review_click', {
      activityId: act.id,
      isRefresh: force,
    });
    setLoadingReview(true);
    setReviewError(null);
    try {
      const res = await apiClient.getActivityAiReview(act.id, force);
      setReview(res.review);
      setAct(res.activity);
      onActivityUpdated(res.activity);
    } catch (err: any) {
      setReviewError(err.message || pick('生成复盘失败', 'Failed to generate ride review.'));
    } finally {
      setLoadingReview(false);
    }
  };

  const safeFtp = Math.max(80, profile.ftp || 200);
  const safeWeight = Math.max(40, profile.weightKg || 60);
  const rideWinsReport = useMemo(
    () => detectRideExecutionWins(act, allActivities && allActivities.length > 0 ? allActivities : [act], safeFtp),
    [act, allActivities, safeFtp]
  );
  const vi = act.avgWatts > 0 && act.npWatts > 0 ? (act.npWatts / act.avgWatts).toFixed(2) : null;
  const ef = act.avgHr && act.avgHr > 50 && act.npWatts > 0 ? (act.npWatts / act.avgHr).toFixed(2) : null;
  const recoveryWindow =
    act.tss >= 180
      ? pick('36–48h 重点恢复', '36–48h priority recovery')
      : act.tss >= 120
        ? pick('24–36h 轻松恢复', '24–36h easy recovery')
        : act.tss >= 70
          ? pick('18–24h 常规恢复', '18–24h normal recovery')
          : pick('12h 轻度恢复', '12h light recovery');

  const decouplingLabel =
    act.decouplingPct === null || act.decouplingPct === undefined
      ? pick('暂无心率解耦', 'No HR decoupling')
      : Math.abs(act.decouplingPct) <= 5
        ? pick('有氧底座扎实', 'Solid aerobic base')
        : Math.abs(act.decouplingPct) <= 8
          ? pick('轻度后程漂移', 'Mild late drift')
          : pick('后程衰减 / 需提前补碳', 'Late fade / fuel earlier');

  const cpEntries = useMemo(() => {
    const list = CP_DURATIONS.map(({ key, zh, en }) => {
      const hit = act.cpWindows?.[key];
      if (!hit || !hit.watts) return null;
      return {
        key,
        label: isEn ? en : zh,
        watts: Math.round(hit.watts),
        wKg: (hit.watts / safeWeight).toFixed(2),
        pctFtp: Math.round((hit.watts / safeFtp) * 100),
        startSec: hit.startSec,
        endSec: hit.endSec,
      };
    }).filter((x): x is NonNullable<typeof x> => x !== null);
    const maxW = Math.max(1, ...list.map((x) => x.watts));
    return list.map((x) => ({ ...x, barPct: Math.round((x.watts / maxW) * 100) }));
  }, [act.cpWindows, safeFtp, safeWeight, isEn]);

  const zoneEntries = useMemo(() => {
    if (!act.zoneSeconds) return [];
    const total = Object.values(act.zoneSeconds).reduce((s, v) => s + v, 0);
    if (total <= 0) return [];
    return (['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'] as Zone[])
      .map((z) => ({
        zone: z,
        label: getZoneLabel(z, locale),
        sec: act.zoneSeconds![z] || 0,
        pct: Math.round(((act.zoneSeconds![z] || 0) / total) * 100),
      }))
      .filter((x) => x.sec >= 15);
  }, [act.zoneSeconds, locale]);

  const suggestedTags = act.countsAsQuality || act.tss >= 110 ? ['recovery', 'endurance'] : ['sweetspot', 'threshold'];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5" onClick={onClose}>
      <div className="absolute inset-0 bg-[#111214]/45 backdrop-blur-[3px]" />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={act.name}
        className="relative w-full max-w-4xl max-h-[92vh] bg-[#F7F7F5] rounded-[22px] shadow-2xl overflow-hidden flex flex-col text-[#18181B]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-white border-b border-[#F2F2EE] flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap text-xs">
              <span className="text-[#A1A1AA] num-tabular">{act.date}</span>
              <span className="text-[#D4D4D8]">·</span>
              <span className="text-[#71717A]">{getOriginLabel(act.originProvider, locale)}</span>
              <span className="text-[#D4D4D8]">·</span>
              <span
                className={`font-medium ${
                  act.countsAsQuality ? 'text-[#D94E1F]' : 'text-[#71717A]'
                }`}
              >
                {STIMULUS_LABELS_I18N[act.stimulusClass]?.[locale] || act.stimulusClass}
              </span>
              {act.stravaActivityId && (
                <>
                  <span
                    onClickCapture={() =>
                      analytics.trackImmediate('view_on_strava_click', {
                        activityId: act.id,
                        surface: 'activity_modal',
                      })
                    }
                  >
                    <ViewOnStravaLink activityId={act.stravaActivityId} />
                  </span>
                  <PoweredByStravaBadge compact />
                </>
              )}
            </div>
            <h2 className="font-editorial text-xl sm:text-2xl font-bold text-[#18181B] truncate">{act.name}</h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={pick('关闭', 'Close')}
            className="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* 6 Telemetry Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="bg-white rounded-2xl p-3.5">
              <div className="text-[11px] text-[#A1A1AA]">{pick('时长 / 距离', 'Time / Distance')}</div>
              <div className="text-base font-bold text-[#18181B] num-tabular mt-1">
                {formatDuration(act.movingSec, locale)}
              </div>
              <div className="text-[11px] text-[#71717A] num-tabular mt-0.5">
                {act.distanceKm} km · ↗ {act.elevationM}m
              </div>
            </div>

            <div className="bg-white rounded-2xl p-3.5">
              <div className="text-[11px] text-[#A1A1AA]">
                {pick('标准化功率 NP', 'Normalized Power')}
              </div>
              <div className="text-base font-bold text-[#18181B] num-tabular mt-1">
                {act.npWatts > 0 ? `${Math.round(act.npWatts)} W` : '—'}
              </div>
              <div className="text-[11px] text-[#71717A] num-tabular mt-0.5">
                {act.avgWatts > 0
                  ? isEn
                    ? `Avg ${Math.round(act.avgWatts)}W${vi ? ` · VI ${vi}` : ''}`
                    : `均功 ${Math.round(act.avgWatts)}W${vi ? ` · VI ${vi}` : ''}`
                  : pick('无功率计数据', 'No power data')}
              </div>
            </div>

            <div className="bg-white rounded-2xl p-3.5">
              <div className="text-[11px] text-[#A1A1AA]">{pick('强度 IF / 负荷', 'IF / Load (TSS)')}</div>
              <div className="text-base font-bold text-[#18181B] num-tabular mt-1">
                {act.npWatts > 0 ? `TSS ${Math.round(act.tss)}` : '—'}
              </div>
              <div className="text-[11px] text-[#71717A] num-tabular mt-0.5">
                {act.npWatts > 0 ? `IF ${act.intensityFactor.toFixed(2)} · ${recoveryWindow.split(' ')[0]}` : recoveryWindow}
              </div>
            </div>

            <div className="bg-white rounded-2xl p-3.5">
              <div className="text-[11px] text-[#A1A1AA]">{pick('真实做功', 'Total Work')}</div>
              <div className="text-base font-bold text-[#18181B] num-tabular mt-1">
                {act.workKj > 0 ? `${act.workKj.toLocaleString()} kJ` : '—'}
              </div>
              <div className="text-[11px] text-[#71717A] num-tabular mt-0.5">
                {act.workKj > 0
                  ? `≈ ${act.workKj.toLocaleString()} kcal`
                  : pick('未计做功', 'Not recorded')}
              </div>
            </div>

            <div className="bg-white rounded-2xl p-3.5">
              <div className="text-[11px] text-[#A1A1AA]">{pick('心率 / 效率 EF', 'HR / Efficiency EF')}</div>
              <div className="text-base font-bold text-[#18181B] num-tabular mt-1">
                {act.avgHr ? `${act.avgHr} bpm` : '—'}
              </div>
              <div className="text-[11px] text-[#71717A] num-tabular mt-0.5">
                {ef ? `EF ${ef}` : pick('无心率或功率', 'No HR or power')}
              </div>
            </div>

            <div className="bg-white rounded-2xl p-3.5">
              <div className="text-[11px] text-[#A1A1AA]">{pick('功率心率解耦', 'Pw:Hr Decoupling')}</div>
              <div
                className={`text-base font-bold num-tabular mt-1 ${
                  act.decouplingPct !== null && act.decouplingPct !== undefined && Math.abs(act.decouplingPct) > 8
                    ? 'text-[#D94E1F]'
                    : 'text-[#18181B]'
                }`}
              >
                {act.decouplingPct !== null && act.decouplingPct !== undefined ? `${act.decouplingPct}%` : '—'}
              </div>
              <div className="text-[11px] text-[#71717A] mt-0.5 truncate">{decouplingLabel}</div>
            </div>
          </div>

          {/* Earned Training Execution Wins Spotlight ("本场高光 · 做得漂亮") */}
          {rideWinsReport.wins.length > 0 && (
            <div className="bg-white rounded-[18px] px-4 py-3.5 sm:px-5 space-y-2 border border-[#ECECE7]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-[#18181B] mr-1">
                  {pick('本场高光 · 做得漂亮', 'What You Nailed')}
                </span>
                {rideWinsReport.wins.map((w) => (
                  <span
                    key={w.id}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium num-tabular ${
                      w.tone === 'gold'
                        ? 'bg-[#FFF6ED] text-[#C2410C]'
                        : 'bg-[#EEFDF3] text-[#15803D]'
                    }`}
                  >
                    {w.tone === 'gold' ? '★ ' : '✦ '}
                    {isEn ? w.badgeEn : w.badgeZh}
                  </span>
                ))}
              </div>
              {(isEn ? rideWinsReport.topSpotlightEn : rideWinsReport.topSpotlightZh) && (
                <p className="text-xs text-[#3F3F46] leading-relaxed">
                  {isEn ? rideWinsReport.topSpotlightEn : rideWinsReport.topSpotlightZh}
                </p>
              )}
            </div>
          )}

          {/* 1-Tap Post-Ride Subjective Leg Feel / RPE Check-In + Direct Strava Writeback */}
          {(() => {
            const currentFeel: 'fresh' | 'normal' | 'heavy' | null =
              act.subjectiveFeel ||
              (typeof act.feel === 'number'
                ? act.feel <= 2
                  ? 'fresh'
                  : act.feel >= 4
                    ? 'heavy'
                    : 'normal'
                : null);
            const FEEL_BTNS: Array<{ id: 'fresh' | 'normal' | 'heavy'; zh: string; en: string }> = [
              { id: 'fresh', zh: '轻松', en: 'Fresh' },
              { id: 'normal', zh: '刚好', en: 'Solid' },
              { id: 'heavy', zh: '偏累', en: 'Heavy' },
            ];
            return (
              <div className="bg-white rounded-[18px] px-4 py-3.5 sm:px-5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[#18181B]">
                      {pick('骑行体感', 'Ride Feel')}
                    </span>
                    <div className="inline-flex items-center gap-1.5">
                      {FEEL_BTNS.map((opt) => {
                        const active = currentFeel === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={savingFeel}
                            onClick={() => handleCheckinFeel(opt.id)}
                            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors disabled:opacity-50 ${
                              active
                                ? opt.id === 'heavy'
                                  ? 'bg-[#D94E1F] text-white'
                                  : 'bg-[#18181B] text-white'
                                : 'bg-[#F7F7F5] text-[#52525B] hover:text-[#18181B]'
                            }`}
                          >
                            {isEn ? opt.en : opt.zh}
                            {active ? ' ✓' : ''}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-1 text-[11px] text-[#71717A] ml-1">
                      <span>RPE</span>
                      {[3, 5, 6, 7, 8, 9].map((val) => {
                        const active = act.rpe === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            disabled={savingFeel}
                            onClick={() => handleCheckinFeel(currentFeel, val, { isManualRpe: true })}
                            className={`w-6 h-6 rounded-md text-[11px] num-tabular transition-colors disabled:opacity-50 ${
                              active
                                ? 'bg-[#18181B] text-white font-semibold'
                                : 'bg-[#F7F7F5] text-[#71717A] hover:text-[#18181B]'
                            }`}
                          >
                            {val}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {act.stravaActivityId && stravaConnected && (
                    <button
                      type="button"
                      disabled={writingStrava}
                      onClick={handlePushStravaWriteback}
                      className="btn-surface h-8 px-3 rounded-[9px] text-xs font-medium text-[#18181B] shrink-0 disabled:opacity-50"
                    >
                      {writingStrava
                        ? pick('写回中…', 'Updating…')
                        : act.writebackStatus === 'written'
                          ? pick('更新 Strava 简报', 'Update Strava Report')
                          : pick('附执行摘要写回 Strava', 'Push Summary to Strava')}
                    </button>
                  )}
                </div>

                {feelFeedback && (
                  <p className="text-[11px] text-[#15803D] leading-relaxed">{feelFeedback}</p>
                )}
                {stravaWriteToast && (
                  <p
                    className={`text-[11px] leading-relaxed ${
                      stravaWriteToast.ok ? 'text-[#15803D]' : 'text-[#B42318]'
                    }`}
                  >
                    {stravaWriteToast.text}
                  </p>
                )}
              </div>
            );
          })()}

          {/* Interactive Stream Chart (Power + HR + Elevation) */}
          <div className="bg-white rounded-[20px] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h3 className="text-sm font-semibold text-[#18181B]">
                  {pick('实测功率与心率曲线', 'Power & Heart Rate Stream')}
                </h3>
                {loadingStream && (
                  <p className="text-[11px] text-[#D94E1F] mt-0.5">
                    {pick('正在按需拉取本场 1Hz 功率流与分段…', 'Fetching 1Hz power stream & segments…')}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-3 text-[11px] text-[#71717A]">
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showHr}
                    onChange={(e) => {
                      analytics.track('activity_chart_layer_toggle', { layer: 'hr', visible: e.target.checked });
                      setShowHr(e.target.checked);
                    }}
                    className="accent-[#B42318]"
                  />
                  {pick('心率', 'HR')}
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showAlt}
                    onChange={(e) => {
                      analytics.track('activity_chart_layer_toggle', { layer: 'alt', visible: e.target.checked });
                      setShowAlt(e.target.checked);
                    }}
                    className="accent-[#D94E1F]"
                  />
                  {pick('海拔', 'Elevation')}
                </label>
              </div>
            </div>

            {streamError && (
              <div className="p-3 rounded-xl bg-[#FEF2F0] text-xs text-[#B42318]">
                {streamError}
              </div>
            )}

            {act.streamPreview && act.streamPreview.length >= 10 ? (
              <RideStreamChart points={act.streamPreview} ftp={safeFtp} showHr={showHr} showAlt={showAlt} />
            ) : loadingStream ? (
              <div className="h-44 rounded-xl bg-[#F7F7F5] flex items-center justify-center gap-2 text-xs text-[#A1A1AA]">
                <span className="inline-block w-4 h-4 border-2 border-[#E5E4DF] border-t-[#18181B] rounded-full animate-spin" />
                {pick('正在解析本场功率流…', 'Parsing ride stream…')}
              </div>
            ) : (
              <div className="py-8 text-center text-xs text-[#A1A1AA] bg-[#F7F7F5] rounded-xl">
                {pick(
                  '本场暂无逐秒流数据（仍可查看下方已统计指标与私教复盘）。',
                  'No 1Hz stream available for this ride — summary metrics and coach review are still available below.'
                )}
              </div>
            )}
          </div>

          {/* 2-Column: Power Zones + Continuous CP Curve */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Z1-Z7 Distribution */}
            <div className="lg:col-span-5 bg-white rounded-[20px] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#18181B]">
                  {pick('功率区间分布', 'Power Zone Distribution')}
                </h3>
                <span className="text-[11px] text-[#A1A1AA] num-tabular">FTP {safeFtp}W</span>
              </div>

              {zoneEntries.length > 0 ? (
                <div className="space-y-2.5">
                  {zoneEntries.map((z) => (
                    <div key={z.zone} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#18181B] font-medium">
                          {z.zone} · {z.label}
                        </span>
                        <span className="text-[#71717A] num-tabular">
                          {formatDuration(z.sec, locale)} ({z.pct}%)
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-[#F2F2EE] overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.max(2, z.pct)}%`, backgroundColor: ZONE_COLORS[z.zone] }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-6 text-center text-xs text-[#A1A1AA]">
                  {pick('本场暂无功率区间统计', 'No power zone data for this ride')}
                </div>
              )}
            </div>

            {/* Continuous CP Peaks */}
            <div className="lg:col-span-7 bg-white rounded-[20px] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#18181B]">
                  {pick('本场连续时间窗峰值（CP）', 'Ride Peak Power Curve (CP)')}
                </h3>
              </div>

              {cpEntries.length > 0 ? (
                <div className="space-y-2">
                  {cpEntries.map((c) => (
                    <div key={c.key} className="grid grid-cols-12 items-center gap-2 text-xs">
                      <span className="col-span-2 font-medium text-[#71717A]">{c.label}</span>
                      <div className="col-span-5 h-2 rounded-full bg-[#F2F2EE] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#646B78]"
                          style={{ width: `${Math.max(8, c.barPct)}%` }}
                        />
                      </div>
                      <div className="col-span-5 flex items-center justify-end gap-2 num-tabular">
                        <strong className="text-[#18181B]">{c.watts}W</strong>
                        <span className="text-[#71717A]">{c.wKg} W/kg</span>
                        <span className="text-[10px] text-[#A1A1AA] hidden sm:inline">
                          {fmtClock(c.startSec)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-6 text-center text-xs text-[#A1A1AA]">
                  {pick('本场暂无连续时间窗峰值数据', 'No continuous peak power data for this ride')}
                </div>
              )}
            </div>
          </div>

          {/* Outdoor Work-Blocks Full Breakdown */}
          <div className="bg-white rounded-[20px] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-[#18181B]">
                {isEn
                  ? `Key Efforts (${act.workBlocks.length} blocks)`
                  : `核心做功块拆解（共 ${act.workBlocks.length} 段）`}
              </h3>
            </div>

            {act.workBlocks.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#F2F2EE] text-[11px] text-[#A1A1AA]">
                      <th className="py-2 pr-3 font-medium">{pick('时间段', 'Time')}</th>
                      <th className="py-2 pr-3 font-medium">{pick('阶段', 'Phase')}</th>
                      <th className="py-2 pr-3 font-medium">{pick('类型', 'Type')}</th>
                      <th className="py-2 pr-3 font-medium">{pick('时长', 'Duration')}</th>
                      <th className="py-2 pr-3 font-medium">{pick('均功 (%FTP)', 'Avg Power (%FTP)')}</th>
                      <th className="py-2 pr-3 font-medium">{pick('心率 / 踏频', 'HR / Cadence')}</th>
                      <th className="py-2 font-medium text-right">{pick('爬升 / 坡度', 'Gain / Grade')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F5F5F2] num-tabular">
                    {act.workBlocks.map((b, i) => (
                      <tr key={i} className="hover:bg-[#F7F7F5]">
                        <td className="py-2.5 pr-3 text-[#71717A] whitespace-nowrap">
                          {fmtClock(b.startSec)}–{fmtClock(b.endSec)}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`text-[11px] ${
                              b.placement === 'late' ? 'text-[#D94E1F] font-medium' : 'text-[#71717A]'
                            }`}
                          >
                            {PLACEMENT_LABEL[b.placement]?.[locale] || b.placement}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 font-medium text-[#18181B] whitespace-nowrap">
                          {translateBlockKind(b.kind, locale)}
                        </td>
                        <td className="py-2.5 pr-3 text-[#18181B]">
                          {formatDuration(b.durationSec, locale)}
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <strong className="text-[#18181B]">{Math.round(b.avgWatts)}W</strong>{' '}
                          <span className="text-[#71717A]">
                            ({Math.round(b.pctFtp ?? (b.avgWatts / safeFtp) * 100)}%)
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-[#71717A] whitespace-nowrap">
                          {b.avgHr ? `${Math.round(b.avgHr)} bpm` : '—'}
                          {b.avgCadence ? ` · ${Math.round(b.avgCadence)} rpm` : ''}
                        </td>
                        <td className="py-2.5 text-right text-[#71717A] whitespace-nowrap">
                          {b.elevationGainM && b.elevationGainM >= 15
                            ? `+${Math.round(b.elevationGainM)}m${b.avgGradePct ? ` (${b.avgGradePct.toFixed(1)}%)` : ''}`
                            : pick('平路', 'Flat')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="py-5 text-center text-xs text-[#A1A1AA] bg-[#F7F7F5] rounded-xl">
                {pick(
                  '本场未检测到独立高强度做功块（属于匀速有氧/恢复骑行或无功率流数据）。',
                  'No distinct high-intensity effort blocks detected (steady endurance/recovery ride or missing power stream).'
                )}
              </div>
            )}
          </div>

          {/* AI Coach Deep Single-Ride Review */}
          <div className="bg-white rounded-[20px] p-5 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h3 className="text-sm font-semibold text-[#18181B]">
                {pick('单场私教点评', 'Coach Ride Readout')}
              </h3>
              <button
                type="button"
                disabled={loadingReview}
                onClick={() => handleGenerateReview(Boolean(review))}
                className={`${review ? 'btn-surface' : 'btn-primary'} px-4 py-1.5 rounded-[10px] text-xs font-medium disabled:opacity-50 shrink-0`}
              >
                {loadingReview
                  ? pick('分析中…', 'Analyzing…')
                  : review
                    ? pick('重新分析', 'Regenerate')
                    : pick('生成点评', 'Generate Readout')}
              </button>
            </div>

            {reviewError && (
              <div className="p-3 rounded-xl bg-[#FEF2F0] text-xs text-[#B42318]">
                {reviewError}
              </div>
            )}

            {review ? (
              <div className="p-4 rounded-xl bg-[#F7F7F5] space-y-2 text-[13px] leading-relaxed text-[#3F3F46]">
                {review
                  .replace(/\*\*([^*\n]+)\*\*/g, '$1')
                  .split(/\n+/)
                  .map((line) => line.trim())
                  .filter(Boolean)
                  .map((line, i) => {
                    const m = line.match(/^([^：:]{2,12})[：:]\s*(.+)$/);
                    if (m) {
                      return (
                        <p key={i} className="m-0">
                          <span className="font-semibold text-[#18181B]">{m[1]}{isEn ? ': ' : '：'}</span>
                          <span>{m[2]}</span>
                        </p>
                      );
                    }
                    return (
                      <p key={i} className="m-0">
                        {line}
                      </p>
                    );
                  })}
              </div>
            ) : loadingReview ? (
              <div className="p-4 rounded-xl bg-[#F7F7F5] text-xs text-[#71717A]">
                {pick('正在生成单场点评…', 'Generating ride readout…')}
              </div>
            ) : null}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-3.5 bg-white border-t border-[#F2F2EE] flex items-center justify-between gap-2 flex-wrap text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => {
                analytics.track('activity_go_nutrition_click', {
                  activityId: act.id,
                  workKj: act.workKj,
                });
                onClose();
                onGoNutrition();
              }}
              className="btn-surface px-3.5 py-1.5 rounded-[9px] font-medium"
            >
              {pick('去营养页看当日预算 →', 'Daily Nutrition Budget →')}
            </button>
            {needsSodium && (
              <button
                type="button"
                disabled={togglingSodium}
                onClick={handleQuickSodiumToggle}
                className={`px-3.5 py-1.5 rounded-[9px] font-medium transition-colors disabled:opacity-50 ${
                  sodiumLogged
                    ? 'bg-[#EEFDF3] text-[#15803D] hover:bg-[#DCFCE7]'
                    : 'bg-[#FFF8F5] text-[#D94E1F] ring-1 ring-[#F3DFD6] hover:bg-[#FCEEE7]'
                }`}
              >
                {togglingSodium
                  ? pick('记录中…', 'Saving…')
                  : sodiumLogged
                    ? pick('✓ 已记补钠', '✓ Sodium Logged')
                    : pick('记本场补钠', 'Log Sodium')}
              </button>
            )}
            {sodiumError && (
              <span className="text-[11px] text-[#B42318]">{sodiumError}</span>
            )}
            <button
              type="button"
              onClick={() => {
                analytics.track('activity_jump_workouts_click', {
                  activityId: act.id,
                  tags: suggestedTags,
                });
                onClose();
                onJumpWorkoutsByTags(suggestedTags);
              }}
              className="btn-surface px-3.5 py-1.5 rounded-[9px] font-medium"
            >
              {act.countsAsQuality || act.tss >= 110
                ? pick('去选一节轻松恢复课 →', 'Pick a Recovery Ride →')
                : pick('去选下一节甜区/阈值课 →', 'Pick Sweet Spot / Threshold →')}
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#71717A] hover:text-[#18181B] px-3 py-1.5 font-medium"
          >
            {pick('关闭', 'Close')}
          </button>
        </div>
      </div>
    </div>
  );
}
