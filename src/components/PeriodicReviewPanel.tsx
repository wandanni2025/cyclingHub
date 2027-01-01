import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Mail, Check, AlertCircle } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { useI18n } from '../i18n';
import { encodeQrMatrix, qrMatrixToSvgPath } from '../utils/qrCode';
import {
  buildPeriodicPosterModel,
  buildPeriodicReviewCopyText,
  formatPosterBarLabel,
  formatPosterRadarShortLabel,
  renderPeriodicReviewPosterPng,
} from '../utils/periodicReviewPoster';
import {
  ZONE_COLORS,
  formatDuration,
  getZoneLabel,
  type AthleteProfile,
  type DailyReviewPayload,
  type HexagonDimensionKey,
  type MonthlyReviewPayload,
  type ParsedRideReviewSections,
  type PeriodicReviewEditorialMeta,
  type PeriodicReviewPeriod,
  type RideReviewWinBadge,
  type WeeklyEmailPrefsPayload,
  type WeeklyReviewPayload,
  type YearlyReviewPayload,
  type Zone,
} from '../types';

const ORDERED_ZONES: Zone[] = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'];

function resolveZoneRows(
  raw?: Record<Zone, number>,
  fallbackDist?: WeeklyReviewPayload['zoneDistribution']
): Array<{ zone: Zone; sec: number; pct: number }> {
  if (raw) {
    const total = ORDERED_ZONES.reduce((s, z) => s + (raw[z] || 0), 0);
    if (total > 0) {
      return ORDERED_ZONES.map((z) => {
        const sec = Math.round(raw[z] || 0);
        return { zone: z, sec, pct: Math.round((sec / total) * 100) };
      }).filter((r) => r.sec >= 15);
    }
  }
  if (fallbackDist) {
    return (
      [
        { zone: 'Z2' as Zone, pct: fallbackDist.lowPct, sec: fallbackDist.lowSec ?? 0 },
        { zone: 'Z4' as Zone, pct: fallbackDist.thresholdPct, sec: fallbackDist.thresholdSec ?? 0 },
        { zone: 'Z5' as Zone, pct: fallbackDist.highPct, sec: fallbackDist.highSec ?? 0 },
      ] as Array<{ zone: Zone; pct: number; sec: number }>
    ).filter((r) => r.pct > 0 || r.sec > 0);
  }
  return [];
}

interface PeriodicReviewPanelProps {
  profile: AthleteProfile;
  isActive?: boolean;
  initialPeriod?: PeriodicReviewPeriod;
  initialWeekKey?: string;
  initialDate?: string;
  initialMonthKey?: string;
  initialYear?: number;
  requestNonce?: number;
  refreshKey?: number;
  dismissedWeeklyReportWeeks?: string[];
  onDismissedWeeksUpdated?: (weeks: string[]) => void;
  dismissedDailyReportSigs?: string[];
  onDismissedDailySigsUpdated?: (sigs: string[]) => void;
  onSelectActivityId?: (activityId: string) => void;
  onOpenCalendarWeek?: (weekStart: string) => void;
  onStart4WkBlock?: (limiter?: HexagonDimensionKey) => void;
  onEmailBound?: () => void;
}

function formatFatSubtext(totalKj: number, isEn: boolean): string {
  const kg = totalKj / 7700;
  if (totalKj <= 0) return isEn ? '0 kJ work' : '暂无做功';
  if (kg < 1) {
    return isEn ? `≈ ${Math.round(kg * 1000)}g fat eq.` : `≈ ${Math.round(kg * 1000)}g 脂肪热量当量`;
  }
  return isEn ? `≈ ${kg.toFixed(1)} kg fat eq.` : `≈ ${kg.toFixed(1)} kg 脂肪热量当量`;
}

function formatDeltaPct(pct: number | null, prefix: string): string | null {
  if (pct === null || !Number.isFinite(pct)) return null;
  const sign = pct > 0 ? '+' : '';
  return `${prefix} ${sign}${pct}%`;
}

function SingleRideDeepReviewBody({
  wins,
  sections,
  rawText,
  fallbackCopy,
  isEn,
}: {
  wins?: RideReviewWinBadge[];
  sections?: ParsedRideReviewSections | null;
  rawText?: string | null;
  fallbackCopy: string;
  isEn: boolean;
}) {
  const hasStructured = Boolean(sections && (sections.verdict || sections.observation || sections.next));
  return (
    <div className="space-y-2.5">
      {wins && wins.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {wins.map((w) => (
            <span
              key={w.id}
              className={`px-2 py-0.5 rounded-[6px] text-[11px] font-semibold num-tabular ${
                w.tone === 'gold'
                  ? 'bg-[#FCF2EE] text-[#D94E1F]'
                  : 'bg-[#EFEFED] text-[#18181B]'
              }`}
            >
              ★ {isEn ? w.badgeEn : w.badgeZh}
            </span>
          ))}
        </div>
      )}

      {hasStructured && sections ? (
        <div className="space-y-1.5 text-[13px] leading-[1.68] text-[#27272A]">
          {sections.verdict && (
            <p className="m-0">
              <span className="font-semibold text-[#18181B]">{isEn ? 'Verdict: ' : '定调：'}</span>
              <span>{sections.verdict}</span>
            </p>
          )}
          {sections.observation && (
            <p className="m-0">
              <span className="font-semibold text-[#18181B]">{isEn ? 'Key read: ' : '观察：'}</span>
              <span>{sections.observation}</span>
            </p>
          )}
          {sections.extra && (
            <p className="m-0 text-xs text-[#52525B]">{sections.extra}</p>
          )}
          {sections.next && (
            <p className="m-0">
              <span className="font-semibold text-[#18181B]">{isEn ? 'Next: ' : '衔接：'}</span>
              <span>{sections.next}</span>
            </p>
          )}
        </div>
      ) : rawText || fallbackCopy ? (
        <p className="m-0 text-[13px] leading-[1.68] text-[#27272A] whitespace-pre-line">
          {rawText || fallbackCopy}
        </p>
      ) : null}
    </div>
  );
}

export function PeriodicReviewPanel({
  profile,
  isActive = true,
  initialPeriod = 'yearly',
  initialWeekKey,
  initialDate,
  initialMonthKey,
  initialYear,
  requestNonce = 0,
  refreshKey = 0,
  dismissedWeeklyReportWeeks = [],
  onDismissedWeeksUpdated,
  dismissedDailyReportSigs = [],
  onDismissedDailySigsUpdated,
  onSelectActivityId,
  onOpenCalendarWeek,
  onStart4WkBlock,
  onEmailBound,
}: PeriodicReviewPanelProps) {
  const { locale, isEn, pick } = useI18n();
  const [period, setPeriod] = useState<PeriodicReviewPeriod>(initialPeriod);
  const [targetDate, setTargetDate] = useState<string | undefined>(initialDate);
  const [targetWeek, setTargetWeek] = useState<string | undefined>(initialWeekKey);
  const [targetMonth, setTargetMonth] = useState<string | undefined>(initialMonthKey);
  const [targetYear, setTargetYear] = useState<number | undefined>(initialYear);
  const fallbackReviewYear = useMemo(() => {
    const cst = new Date(Date.now() + 8 * 3600_000);
    const y = cst.getUTCFullYear();
    const m = cst.getUTCMonth() + 1;
    return m === 1 ? y - 1 : y;
  }, []);

  const [posterTheme, setPosterTheme] = useState<'light' | 'dark'>('light');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [daily, setDaily] = useState<DailyReviewPayload | null>(null);
  const [weekly, setWeekly] = useState<WeeklyReviewPayload | null>(null);
  const [monthly, setMonthly] = useState<MonthlyReviewPayload | null>(null);
  const [yearly, setYearly] = useState<YearlyReviewPayload | null>(null);
  const [emailPrefs, setEmailPrefs] = useState<WeeklyEmailPrefsPayload | null>(null);

  const [emailInput, setEmailInput] = useState('');
  const [editingEmail, setEditingEmail] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [exportingPoster, setExportingPoster] = useState(false);
  const [posterFeedback, setPosterFeedback] = useState<string | null>(null);
  const [wechatPreviewUrl, setWechatPreviewUrl] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState(false);

  const [latestPushableBanner, setLatestPushableBanner] = useState<{
    weekKey: string;
    shouldShow: boolean;
    dismissed: boolean;
  } | null>(null);
  const autoDismissedWeeksRef = useRef<Set<string>>(new Set());
  const [latestDailyBanner, setLatestDailyBanner] = useState<{
    date: string;
    dailySig: string;
    shouldShow: boolean;
    dismissed: boolean;
  } | null>(null);
  const autoDismissedDailySigsRef = useRef<Set<string>>(new Set());

  const realQrSvg = useMemo(() => {
    try {
      return qrMatrixToSvgPath(encodeQrMatrix('https://hub.cycline.top'), 2);
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!requestNonce) return;
    setPeriod(initialPeriod);
    if (initialWeekKey) setTargetWeek(initialWeekKey);
    if (initialDate) setTargetDate(initialDate);
    if (initialMonthKey) setTargetMonth(initialMonthKey);
    if (initialYear) setTargetYear(initialYear);
  }, [requestNonce, initialPeriod, initialWeekKey, initialDate, initialMonthKey, initialYear]);

  const loadReview = useCallback(async () => {
    setLoading(true);
    setError(null);
    setWechatPreviewUrl(null);
    try {
      const res = await apiClient.getPeriodicReview({
        period,
        date: period === 'daily' ? targetDate : undefined,
        week: period === 'weekly' ? targetWeek : undefined,
        month: period === 'monthly' ? targetMonth : undefined,
        year: period === 'yearly' ? targetYear : undefined,
      });
      setEmailPrefs(res.emailPrefs);
      if (res.banner) {
        setLatestPushableBanner({
          weekKey: res.banner.weekKey,
          shouldShow: Boolean(res.banner.shouldShow),
          dismissed: Boolean(res.banner.dismissed),
        });
      }
      if (res.dailyBanner) {
        setLatestDailyBanner({
          date: res.dailyBanner.date,
          dailySig: res.dailyBanner.dailySig,
          shouldShow: Boolean(res.dailyBanner.shouldShow),
          dismissed: Boolean(res.dailyBanner.dismissed),
        });
      } else {
        setLatestDailyBanner(null);
      }
      if (period === 'daily' && res.daily) {
        setDaily(res.daily);
        if (!targetDate) setTargetDate(res.daily.date);
      } else if (period === 'weekly' && res.weekly) {
        setWeekly(res.weekly);
        if (!targetWeek) setTargetWeek(res.weekly.weekKey);
      } else if (period === 'monthly' && res.monthly) {
        setMonthly(res.monthly);
        if (!targetMonth) setTargetMonth(res.monthly.monthKey);
      } else if (period === 'yearly' && res.yearly) {
        setYearly(res.yearly);
        if (!targetYear) setTargetYear(res.yearly.year);
      }
      analytics.track('periodic_review_view', {
        period,
        surface: 'calendar_review_tab',
      });
    } catch (err: any) {
      setError(err?.message || pick('复盘数据加载失败', 'Failed to load review data'));
    } finally {
      setLoading(false);
    }
  }, [period, targetDate, targetWeek, targetMonth, targetYear, pick]);

  useEffect(() => {
    void loadReview();
  }, [loadReview, refreshKey, profile.ftp, profile.weightKg]);

  useEffect(() => {
    if (!isActive || period !== 'weekly' || !weekly || !latestPushableBanner) return;
    const wk = latestPushableBanner.weekKey;
    if (weekly.weekKey !== wk) return;
    if (!latestPushableBanner.shouldShow || latestPushableBanner.dismissed) return;
    if (dismissedWeeklyReportWeeks.includes(wk) || autoDismissedWeeksRef.current.has(wk)) return;

    autoDismissedWeeksRef.current.add(wk);
    let nextLocal: string[] = [wk];
    try {
      const lsKey = `chub_dismissed_weekly_reports_v1_${profile.id}`;
      const saved = JSON.parse(localStorage.getItem(lsKey) || '[]');
      if (Array.isArray(saved)) {
        nextLocal = Array.from(
          new Set([...saved.filter((x): x is string => typeof x === 'string'), wk])
        ).slice(-104);
      }
      localStorage.setItem(lsKey, JSON.stringify(nextLocal));
    } catch {
      // ignore storage errors
    }

    const merged = Array.from(new Set([...dismissedWeeklyReportWeeks, ...nextLocal])).slice(-104);
    onDismissedWeeksUpdated?.(merged);
    setLatestPushableBanner((prev) =>
      prev && prev.weekKey === wk ? { ...prev, dismissed: true, shouldShow: false } : prev
    );

    void apiClient
      .dismissWeeklyReport(wk, 'open')
      .then((res) => {
        if (Array.isArray(res.dismissedWeeklyReportWeeks)) {
          onDismissedWeeksUpdated?.(res.dismissedWeeklyReportWeeks);
        }
      })
      .catch(() => {
        // ignore offline dismissal error
      });
  }, [
    isActive,
    period,
    weekly,
    latestPushableBanner,
    dismissedWeeklyReportWeeks,
    onDismissedWeeksUpdated,
    profile.id,
  ]);

  useEffect(() => {
    if (!isActive || period !== 'daily' || !daily || !latestDailyBanner) return;
    if (daily.date !== latestDailyBanner.date) return;
    const sig = latestDailyBanner.dailySig;
    if (!latestDailyBanner.shouldShow || latestDailyBanner.dismissed) return;
    if (dismissedDailyReportSigs.includes(sig) || autoDismissedDailySigsRef.current.has(sig)) return;

    autoDismissedDailySigsRef.current.add(sig);
    let nextLocal: string[] = [sig];
    try {
      const lsKey = `chub_dismissed_daily_reports_v1_${profile.id}`;
      const saved = JSON.parse(localStorage.getItem(lsKey) || '[]');
      if (Array.isArray(saved)) {
        nextLocal = Array.from(
          new Set([...saved.filter((x): x is string => typeof x === 'string'), sig])
        ).slice(-40);
      }
      localStorage.setItem(lsKey, JSON.stringify(nextLocal));
    } catch {
      // ignore storage errors
    }

    const merged = Array.from(new Set([...dismissedDailyReportSigs, ...nextLocal])).slice(-40);
    onDismissedDailySigsUpdated?.(merged);
    setLatestDailyBanner((prev) =>
      prev && prev.dailySig === sig ? { ...prev, dismissed: true, shouldShow: false } : prev
    );

    void apiClient
      .dismissDailyReport(sig, 'open')
      .then((res) => {
        if (Array.isArray(res.dismissedDailyReportSigs)) {
          onDismissedDailySigsUpdated?.(res.dismissedDailyReportSigs);
        }
      })
      .catch(() => {
        // ignore offline dismissal error
      });
  }, [
    isActive,
    period,
    daily,
    latestDailyBanner,
    dismissedDailyReportSigs,
    onDismissedDailySigsUpdated,
    profile.id,
  ]);

  const handlePeriodSwitch = (next: PeriodicReviewPeriod) => {
    if (next === period) return;
    analytics.track('periodic_review_period_switch', { from: period, to: next });
    setPeriod(next);
    setPosterFeedback(null);
    setWechatPreviewUrl(null);
  };

  const handleThemeSwitch = (next: 'light' | 'dark') => {
    if (next === posterTheme) return;
    analytics.track('periodic_review_poster_theme_switch', { period, theme: next });
    setPosterTheme(next);
    setWechatPreviewUrl(null);
  };

  const shiftDaily = (deltaDays: number) => {
    if (!daily) return;
    const dt = new Date(Date.parse(`${daily.date}T00:00:00Z`) + deltaDays * 86_400_000);
    const nextDate = dt.toISOString().slice(0, 10);
    analytics.track('periodic_review_nav', { period: 'daily', dir: deltaDays < 0 ? 'prev' : 'next' });
    setTargetDate(nextDate);
  };

  const shiftWeekly = (dir: -1 | 1) => {
    if (!weekly) return;
    analytics.track('periodic_review_nav', { period: 'weekly', dir: dir < 0 ? 'prev' : 'next' });
    setTargetWeek(dir < 0 ? weekly.prevWeekKey : weekly.nextWeekKey);
  };

  const shiftMonthly = (dir: -1 | 1) => {
    if (!monthly) return;
    analytics.track('periodic_review_nav', { period: 'monthly', dir: dir < 0 ? 'prev' : 'next' });
    setTargetMonth(dir < 0 ? monthly.prevMonthKey : monthly.nextMonthKey);
  };

  const shiftYearly = (dir: -1 | 1) => {
    if (!yearly) return;
    analytics.track('periodic_review_nav', { period: 'yearly', dir: dir < 0 ? 'prev' : 'next' });
    setTargetYear(dir < 0 ? yearly.prevYear : yearly.nextYear);
  };

  const posterModel = useMemo(
    () =>
      buildPeriodicPosterModel({
        period,
        isEn,
        nickname: profile.nickname,
        daily,
        weekly,
        monthly,
        yearly,
      }),
    [period, isEn, profile.nickname, daily, weekly, monthly, yearly]
  );

  const activeEditorial: PeriodicReviewEditorialMeta | null =
    period === 'yearly'
      ? yearly?.editorial || null
      : period === 'monthly'
        ? monthly?.editorial || null
        : period === 'weekly'
          ? weekly?.editorial || null
          : daily?.editorial || null;

  const kpiTiles = useMemo<Array<{ label: string; value: string; sub: string }>>(() => {
    if (period === 'yearly' && yearly) {
      const yoySub =
        yearly.yoyDistDeltaPct !== null
          ? isEn
            ? `${yearly.yoyDistDeltaPct >= 0 ? '+' : ''}${yearly.yoyDistDeltaPct}% YoY`
            : `同比 ${yearly.yoyDistDeltaPct >= 0 ? '+' : ''}${yearly.yoyDistDeltaPct}%`
          : isEn
            ? `${yearly.ridesCount} rides`
            : `${yearly.ridesCount} 场骑行`;
      return [
        {
          label: pick('骑行总距离', 'Total Distance'),
          value: `${yearly.distanceKm.toLocaleString()} km`,
          sub: isEn
            ? `≈ ${(yearly.distanceKm / 40075).toFixed(2)}× Earth · ${yoySub}`
            : `≈ 绕赤道 ${(yearly.distanceKm / 40075).toFixed(2)} 圈 · ${yoySub}`,
        },
        {
          label: pick('鞍上总时长', 'Time on Bike'),
          value: `${(yearly.durationSec / 3600).toFixed(1)} h`,
          sub: isEn
            ? `${yearly.activeDays} / ${yearly.daysInPeriod} days (${yearly.attendancePct}%)`
            : `出勤 ${yearly.activeDays} / ${yearly.daysInPeriod} 天（${yearly.attendancePct}%）`,
        },
        {
          label: pick('年度累计爬升', 'Elevation Gain'),
          value: `${yearly.elevationM.toLocaleString()} m`,
          sub: isEn
            ? `≈ ${yearly.everests.toFixed(1)}× Everest`
            : `≈ 连续登顶 ${yearly.everests.toFixed(1)} 座珠峰`,
        },
        {
          label: pick('年度机械做功', 'Total Work'),
          value: `${yearly.totalKj.toLocaleString()} kJ`,
          sub: formatFatSubtext(yearly.totalKj, isEn),
        },
      ];
    }

    if (period === 'monthly' && monthly) {
      const daysInMonth = Number(monthly.monthEnd.slice(8, 10)) || 30;
      const attPct = Math.min(100, Math.round((monthly.activeDays / daysInMonth) * 100));
      const eftpNote =
        monthly.comparison.eFtpDeltaWatts !== null
          ? `eFTP ${monthly.comparison.eFtpDeltaWatts >= 0 ? '+' : ''}${monthly.comparison.eFtpDeltaWatts}W`
          : `↗ ${monthly.elevationM.toLocaleString()} m`;
      const weeksInMonth = Math.max(1, daysInMonth / 7);
      return [
        {
          label: pick('本月距离', 'Distance'),
          value: `${Math.round(monthly.distanceKm).toLocaleString()} km`,
          sub: eftpNote,
        },
        {
          label: pick('运动时长', 'Duration'),
          value: `${(monthly.durationSec / 3600).toFixed(1)} h`,
          sub: isEn
            ? `${monthly.activeDays} / ${daysInMonth} days (${attPct}%)`
            : `出勤 ${monthly.activeDays} / ${daysInMonth} 天（${attPct}%）`,
        },
        {
          label: pick('月度总负荷', 'Monthly Load'),
          value: `${monthly.totalTss.toLocaleString()} TSS`,
          sub: isEn
            ? `avg ${Math.round(monthly.totalTss / weeksInMonth)} TSS / wk`
            : `周均 ${Math.round(monthly.totalTss / weeksInMonth)} TSS`,
        },
        {
          label: pick('月度总做功', 'Total Work'),
          value: `${monthly.totalKj.toLocaleString()} kJ`,
          sub: formatFatSubtext(monthly.totalKj, isEn),
        },
      ];
    }

    if (period === 'weekly' && weekly) {
      const avgHrPerRide =
        weekly.ridesCount > 0 ? (weekly.durationSec / 3600 / weekly.ridesCount).toFixed(1) : '0.0';
      const deltaStr = formatDeltaPct(weekly.tssDeltaPct, isEn ? 'vs prev' : '较上周');
      return [
        {
          label: pick('本周距离', 'Distance'),
          value: `${weekly.distanceKm.toFixed(1)} km`,
          sub: isEn ? `${weekly.ridesCount} rides` : `${weekly.ridesCount} 场骑行`,
        },
        {
          label: pick('运动时长', 'Duration'),
          value: `${(weekly.durationSec / 3600).toFixed(1)} h`,
          sub: isEn ? `avg ${avgHrPerRide}h / ride` : `场均 ${avgHrPerRide} 小时`,
        },
        {
          label: pick('周训练负荷', 'Weekly Load'),
          value: `${weekly.totalTss} TSS`,
          sub:
            deltaStr ||
            (weekly.totalPlannedCount > 0
              ? pick(`课表 ${weekly.completedPlannedCount}/${weekly.totalPlannedCount}`, `Plan ${weekly.completedPlannedCount}/${weekly.totalPlannedCount}`)
              : `↗ ${weekly.elevationM.toLocaleString()} m`),
        },
        {
          label: pick('骑行机械做功', 'Total Work'),
          value: `${weekly.totalKj.toLocaleString()} kJ`,
          sub: formatFatSubtext(weekly.totalKj, isEn),
        },
      ];
    }

    if (period === 'daily' && daily) {
      const mainRide = [...daily.rides].sort((a, b) => (b.tss || 0) - (a.tss || 0))[0] || null;
      const totalSec = daily.rides.reduce((s, r) => s + (r.movingSec || 0), 0);
      const totalTss = Math.round(daily.rides.reduce((s, r) => s + (r.tss || 0), 0));
      const totalKj = Math.round(daily.rides.reduce((s, r) => s + (r.workKj || 0), 0));
      const npW = mainRide ? Math.round(mainRide.npWatts || mainRide.avgWatts || 0) : 0;
      const wKg = npW > 0 ? (npW / Math.max(35, profile.weightKg || 65)).toFixed(2) : null;
      const remKcal = daily.nutrition.targetKcal - daily.nutrition.consumedKcal;
      return [
        {
          label: pick('标准化功率 NP', 'Normalized Power'),
          value: npW > 0 ? `${npW} W` : '—',
          sub:
            mainRide && wKg
              ? `${wKg} W/kg · IF ${mainRide.intensityFactor.toFixed(2)}`
              : pick('无功率流', 'No power data'),
        },
        {
          label: pick('训练负荷', 'Training Load'),
          value: `${totalTss} TSS`,
          sub: mainRide
            ? mainRide.countsAsQuality
              ? pick('质量主课', 'Quality session')
              : pick('有氧积累', 'Aerobic session')
            : pick('休息日', 'Rest day'),
        },
        {
          label: pick('运动时长', 'Duration'),
          value: `${(totalSec / 3600).toFixed(1)} h`,
          sub: isEn ? `${totalKj.toLocaleString()} kJ` : `有效做功 ${totalKj.toLocaleString()} kJ`,
        },
        {
          label: pick('今日热量余量', 'Calorie Remaining'),
          value: `${remKcal.toLocaleString()} kcal`,
          sub: isEn
            ? `In ${daily.nutrition.consumedKcal} / ${daily.nutrition.targetKcal}`
            : `已摄入 ${daily.nutrition.consumedKcal} / ${daily.nutrition.targetKcal} kcal`,
        },
      ];
    }

    return [];
  }, [period, yearly, monthly, weekly, daily, isEn, pick, profile.weightKg]);

  const handleExportPoster = async () => {
    if (!posterModel || exportingPoster) return;
    setExportingPoster(true);
    setPosterFeedback(null);
    try {
      const dataUrl = renderPeriodicReviewPosterPng({
        model: posterModel,
        theme: posterTheme,
        isEn,
      });
      if (!dataUrl) {
        setPosterFeedback(pick('图片生成失败，请重试', 'Export failed, please retry'));
        return;
      }
      analytics.track('periodic_review_poster_export', {
        period,
        theme: posterTheme,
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
          const file = new File([blob], `${posterModel.downloadSlug}.png`, { type: 'image/png' });
          if (!navigator.canShare || navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: posterModel.periodTitle });
            return;
          }
        } catch (err: unknown) {
          if ((err as { name?: string })?.name === 'AbortError') return;
        }
      }

      if (isWeChat) {
        setWechatPreviewUrl(dataUrl);
        return;
      }

      const link = document.createElement('a');
      link.download = `${posterModel.downloadSlug}.png`;
      link.href = dataUrl;
      link.click();
      setPosterFeedback(pick('已保存高清战报 PNG', 'Poster PNG saved'));
      window.setTimeout(() => setPosterFeedback(null), 2400);
    } finally {
      setExportingPoster(false);
    }
  };

  const handleCopyText = async () => {
    if (!posterModel) return;
    const text = buildPeriodicReviewCopyText(posterModel, isEn);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(true);
      analytics.track('periodic_review_copy_text', { period });
      window.setTimeout(() => setCopiedText(false), 2000);
    } catch {
      // ignore clipboard denial
    }
  };

  const handleToggleEmailEnabled = async () => {
    if (!emailPrefs || savingEmail) return;
    const nextEnabled = !emailPrefs.emailEnabled;
    setSavingEmail(true);
    setEmailFeedback(null);
    try {
      const res = await apiClient.updateWeeklyReportPreferences({ emailEnabled: nextEnabled });
      setEmailPrefs(res.emailPrefs);
      analytics.track('weekly_report_email_pref_change', {
        enabled: nextEnabled,
        hasEmail: res.emailPrefs.hasEmail,
      });
      setEmailFeedback({
        tone: 'ok',
        text: nextEnabled
          ? pick('已开启每周一早周报邮件推送', 'Monday weekly email enabled')
          : pick('已关闭周报邮件推送', 'Weekly email paused'),
      });
    } catch (err: any) {
      setEmailFeedback({ tone: 'err', text: err?.message || pick('保存失败', 'Save failed') });
    } finally {
      setSavingEmail(false);
    }
  };

  const handleToggleDailyEmailEnabled = async () => {
    if (!emailPrefs || savingEmail) return;
    const currentDaily =
      typeof emailPrefs.dailyEnabled === 'boolean'
        ? emailPrefs.dailyEnabled
        : emailPrefs.emailEnabled;
    const nextEnabled = !currentDaily;
    setSavingEmail(true);
    setEmailFeedback(null);
    try {
      const res = await apiClient.updateWeeklyReportPreferences({ dailyEnabled: nextEnabled });
      setEmailPrefs(res.emailPrefs);
      analytics.track('daily_email_pref_toggle', {
        enabled: nextEnabled,
        hasEmail: res.emailPrefs.hasEmail,
      });
      setEmailFeedback({
        tone: 'ok',
        text: nextEnabled
          ? pick('已开启骑后日报邮件推送', 'Post-ride daily email enabled')
          : pick('已关闭骑后日报邮件推送', 'Post-ride daily email paused'),
      });
    } catch (err: any) {
      setEmailFeedback({ tone: 'err', text: err?.message || pick('保存失败', 'Save failed') });
    } finally {
      setSavingEmail(false);
    }
  };

  const handleSaveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = emailInput.trim();
    if (!clean || savingEmail) return;
    setSavingEmail(true);
    setEmailFeedback(null);
    try {
      const res = await apiClient.updateWeeklyReportPreferences({
        emailEnabled: true,
        email: clean,
      });
      setEmailPrefs(res.emailPrefs);
      setEmailInput('');
      setEditingEmail(false);
      onEmailBound?.();
      analytics.track('weekly_report_email_pref_change', {
        enabled: true,
        hasEmail: res.emailPrefs.hasEmail,
        emailUpdated: true,
      });
      setEmailFeedback({
        tone: 'ok',
        text: pick('邮箱已保存并开启周报推送', 'Email saved and weekly push enabled'),
      });
    } catch (err: any) {
      setEmailFeedback({
        tone: 'err',
        text: err?.message || pick('邮箱格式无效或已被占用', 'Invalid or taken email'),
      });
    } finally {
      setSavingEmail(false);
    }
  };

  const handleSendTestEmail = async () => {
    if (sendingTest) return;
    setSendingTest(true);
    setEmailFeedback(null);
    try {
      const res = await apiClient.sendTestWeeklyReport(weekly?.weekKey);
      analytics.track('weekly_report_email_test_send', {
        ok: true,
        weekKey: res.weekKey || weekly?.weekKey || null,
      });
      setEmailFeedback({
        tone: 'ok',
        text: pick(
          `测试周报已发送至 ${res.emailMasked || emailPrefs?.emailMasked || ''}`,
          `Test email sent to ${res.emailMasked || emailPrefs?.emailMasked || ''}`
        ),
      });
    } catch (err: any) {
      analytics.track('weekly_report_email_test_send', {
        ok: false,
        code: err?.code || 'error',
      });
      setEmailFeedback({
        tone: 'err',
        text: err?.message || pick('测试邮件发送失败', 'Failed to send test email'),
      });
    } finally {
      setSendingTest(false);
    }
  };

  const currentRangeLabel =
    period === 'daily'
      ? daily?.date || targetDate || '—'
      : period === 'monthly'
        ? monthly
          ? isEn
            ? monthly.labelEn
            : monthly.labelZh
          : targetMonth || '—'
        : period === 'yearly'
          ? yearly
            ? isEn
              ? yearly.labelEn
              : yearly.labelZh
            : `${targetYear || fallbackReviewYear} 年度`
          : weekly
            ? (isEn ? weekly.labelEn : weekly.labelZh).replace(/^(?:周报|Weekly)\s*·\s*/, '')
            : targetWeek || '—';

  const canGoNext =
    period === 'daily'
      ? Boolean(daily?.canGoNext)
      : period === 'monthly'
        ? Boolean(monthly?.canGoNext)
        : period === 'yearly'
          ? Boolean(yearly?.canGoNext)
          : Boolean(weekly?.canGoNext);

  const tabs: Array<{ key: PeriodicReviewPeriod; label: string }> = [
    { key: 'daily', label: pick('日复盘', 'Daily') },
    { key: 'weekly', label: pick('周复盘', 'Weekly') },
    { key: 'monthly', label: pick('月复盘', 'Monthly') },
    {
      key: 'yearly',
      label: pick(
        `${yearly?.year || targetYear || fallbackReviewYear} 年度`,
        `${yearly?.year || targetYear || fallbackReviewYear}`
      ),
    },
  ];
  const activeIdx = Math.max(0, tabs.findIndex((t) => t.key === period));
  const darkPoster = posterTheme === 'dark';

  const bars = activeEditorial?.bars || [];
  const maxBarV = Math.max(...bars.map((b) => b.value), 1);

  const handleStep = (dir: -1 | 1) => {
    if (period === 'daily') shiftDaily(dir);
    else if (period === 'monthly') shiftMonthly(dir);
    else if (period === 'yearly') shiftYearly(dir);
    else shiftWeekly(dir);
  };

  return (
    <div className="space-y-5">
      {/* Top Controls: 4-tab Period Switcher + Stepper + Poster Theme Toggle */}
      <section className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={pick('复盘周期维度', 'Review granularity')}
          className="segmented-track relative inline-grid grid-cols-4 p-1 rounded-[12px] h-9 items-center text-xs select-none shrink-0"
        >
          <span
            aria-hidden="true"
            style={{ transform: `translateX(${activeIdx * 100}%)` }}
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/4)] rounded-[9px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          />
          {tabs.map((t) => {
            const active = period === t.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handlePeriodSwitch(t.key)}
                className={`relative z-10 h-full px-3 sm:px-3.5 rounded-[9px] font-medium whitespace-nowrap transition-colors ${
                  active ? 'text-[#18181B] font-semibold' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex items-center gap-1.5 px-2.5 h-9 rounded-[12px] bg-white num-tabular">
            <button
              type="button"
              onClick={() => handleStep(-1)}
              aria-label={pick('上一周期', 'Previous period')}
              className="text-[#A1A1AA] hover:text-[#18181B] p-0.5 transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-semibold text-[#18181B] min-w-[92px] text-center">{currentRangeLabel}</span>
            <button
              type="button"
              disabled={!canGoNext}
              onClick={() => handleStep(1)}
              aria-label={pick('下一周期', 'Next period')}
              className="text-[#A1A1AA] hover:text-[#18181B] p-0.5 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="inline-flex p-1 rounded-[12px] bg-[#EFEFED] font-medium h-9 items-center">
            <button
              type="button"
              onClick={() => handleThemeSwitch('light')}
              className={`px-3 h-full rounded-[9px] transition-colors whitespace-nowrap ${
                !darkPoster ? 'bg-white text-[#18181B] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.05)]' : 'text-[#71717A] hover:text-[#18181B]'
              }`}
            >
              {pick('浅色画报', 'Light')}
            </button>
            <button
              type="button"
              onClick={() => handleThemeSwitch('dark')}
              className={`px-3 h-full rounded-[9px] transition-colors whitespace-nowrap ${
                darkPoster ? 'bg-white text-[#18181B] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.05)]' : 'text-[#71717A] hover:text-[#18181B]'
              }`}
            >
              {pick('深色黑曜', 'Dark')}
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div className="px-4 py-3 rounded-[14px] bg-[#FEF2F0] text-[#B42318] text-xs flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => void loadReview()} className="font-semibold underline">
            {pick('重试', 'Retry')}
          </button>
        </div>
      )}

      {loading && !activeEditorial ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7 bg-white rounded-[20px] p-6 space-y-4 skeleton-surface">
            <div className="skeleton-block h-5 w-44" />
            <div className="skeleton-block h-7 w-4/5" />
            <div className="skeleton-block h-20 w-full rounded-[14px]" />
            <div className="grid grid-cols-2 gap-3">
              <div className="skeleton-block h-24 rounded-[14px]" />
              <div className="skeleton-block h-24 rounded-[14px]" />
              <div className="skeleton-block h-24 rounded-[14px]" />
              <div className="skeleton-block h-24 rounded-[14px]" />
            </div>
          </div>
          <div className="lg:col-span-5 bg-white rounded-[20px] p-6 space-y-4 skeleton-surface">
            <div className="skeleton-block h-10 w-40" />
            <div className="skeleton-block h-16 w-full rounded-[12px]" />
            <div className="skeleton-block h-36 w-full rounded-[12px]" />
            <div className="skeleton-block h-24 w-full rounded-[12px]" />
          </div>
        </div>
      ) : null}

      {activeEditorial && (
        <div
          className={`grid grid-cols-1 lg:grid-cols-12 gap-5 items-start transition-opacity ${
            loading ? 'opacity-65' : 'opacity-100'
          }`}
        >
          {/* ── LEFT 7 COLS: Editorial Review & KPIs ─────────────── */}
          <div className="lg:col-span-7 space-y-5">
            {/* Card 1: Persona + Percentile + Headline + Coach Praise + 4 KPIs */}
            <section className="bg-white rounded-[20px] p-6 space-y-5">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs num-tabular">
                  <div className="inline-flex items-center gap-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-[6px] bg-[#18181B] text-white font-semibold">
                      {isEn ? activeEditorial.riderTypeEn : activeEditorial.riderTypeZh}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-[6px] bg-[#FCF2EE] text-[#D94E1F] font-semibold">
                      {isEn ? activeEditorial.rankBadgeEn : activeEditorial.rankBadgeZh}
                    </span>
                  </div>
                  <span className="text-[#71717A] font-medium">
                    {isEn ? activeEditorial.contextLineEn : activeEditorial.contextLineZh}
                  </span>
                </div>
                <h1 className="font-editorial text-xl font-bold tracking-tight text-[#18181B] leading-snug">
                  {isEn ? activeEditorial.headlineEn : activeEditorial.headlineZh}
                </h1>
              </div>

              <div className="rounded-[14px] bg-[#FAF9F6] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-xs font-semibold text-[#D94E1F]">
                    {period === 'daily' && daily && daily.rides.length >= 2
                      ? pick('全日综合复盘', 'All-Day Synthesis')
                      : pick('私教复盘评语', 'Coach Review')}
                  </div>
                  {period === 'daily' && daily && daily.rides.length === 1 && onSelectActivityId && (
                    <button
                      type="button"
                      onClick={() => {
                        analytics.track('periodic_review_record_click', {
                          period: 'daily',
                          activityId: daily.rides[0].id,
                        });
                        onSelectActivityId(daily.rides[0].id);
                      }}
                      className="text-xs font-medium text-[#71717A] hover:text-[#18181B] transition-colors"
                    >
                      {pick('1Hz 曲线详情 →', '1Hz Detail →')}
                    </button>
                  )}
                </div>

                {period === 'daily' && daily && daily.rides.length === 1 ? (
                  <SingleRideDeepReviewBody
                    wins={daily.rides[0].wins}
                    sections={daily.rides[0].aiReviewSections}
                    rawText={daily.rides[0].aiReviewText}
                    fallbackCopy={isEn ? activeEditorial.coachCopyEn : activeEditorial.coachCopyZh}
                    isEn={isEn}
                  />
                ) : (
                  <p className="text-[13.5px] leading-[1.7] text-[#27272A]">
                    {isEn ? activeEditorial.coachCopyEn : activeEditorial.coachCopyZh}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 num-tabular">
                {kpiTiles.map((k) => (
                  <div key={k.label} className="rounded-[14px] bg-[#FAF9F6] p-4">
                    <div className="text-xs text-[#71717A]">{k.label}</div>
                    <div className="text-[22px] sm:text-2xl font-bold text-[#18181B] mt-1 tracking-tight leading-tight">
                      {k.value}
                    </div>
                    <div className="text-xs text-[#71717A] mt-1">{k.sub}</div>
                  </div>
                ))}
              </div>
            </section>

            {/* Multi-Ride Per-Ride Deep Reviews (2+ rides on same day) */}
            {period === 'daily' && daily && daily.rides.length >= 2 && (
              <section className="bg-white rounded-[20px] p-6 space-y-4">
                <div className="flex items-center justify-between gap-2 text-xs num-tabular">
                  <h2 className="text-sm font-semibold text-[#18181B]">
                    {pick('分场执行深评', 'Per-Ride Deep Reviews')}
                  </h2>
                  <span className="text-[#8A8A93]">
                    {pick(`${daily.rides.length} 场骑行`, `${daily.rides.length} rides`)}
                  </span>
                </div>
                <div className="space-y-3">
                  {daily.rides.map((r, idx) => {
                    const rDur =
                      r.movingSec >= 3600
                        ? `${(r.movingSec / 3600).toFixed(1)}h`
                        : `${Math.round(r.movingSec / 60)}m`;
                    return (
                      <div key={r.id} className="rounded-[14px] bg-[#FAF9F6] p-4 space-y-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (!onSelectActivityId) return;
                              analytics.track('periodic_review_record_click', {
                                period: 'daily',
                                activityId: r.id,
                              });
                              onSelectActivityId(r.id);
                            }}
                            className="text-left text-sm font-semibold text-[#18181B] hover:text-[#D94E1F] transition-colors inline-flex items-center gap-1.5 min-w-0"
                          >
                            <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-[5px] bg-[#EFEFED] text-[#52525B] shrink-0">
                              {idx === 0
                                ? pick('主课', 'Main')
                                : r.countsAsQuality
                                  ? pick('质量', 'Key')
                                  : pick(`场次 ${idx + 1}`, `Ride ${idx + 1}`)}
                            </span>
                            <span className="truncate">{r.name}</span>
                            <span className="text-xs text-[#A1A1AA] shrink-0">↗</span>
                          </button>
                          <div className="text-xs text-[#71717A] num-tabular shrink-0">
                            {[
                              rDur,
                              r.distanceKm > 0 ? `${r.distanceKm.toFixed(1)} km` : null,
                              r.npWatts > 0 ? `${r.npWatts}W NP` : null,
                              r.intensityFactor > 0 ? `IF ${r.intensityFactor.toFixed(2)}` : null,
                              `${r.tss} TSS`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </div>
                        {r.workBlocksSummary && (
                          <div className="text-xs text-[#71717A] num-tabular">
                            {r.workBlocksSummary}
                          </div>
                        )}
                        <SingleRideDeepReviewBody
                          wins={r.wins}
                          sections={r.aiReviewSections}
                          rawText={r.aiReviewText}
                          fallbackCopy={r.aiReviewSummary || ''}
                          isEn={isEn}
                        />
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Card 2: Monochrome Rhythm Bars + Signature Records */}
            <section className="bg-white rounded-[20px] p-6 space-y-5">
              <div className="flex items-center justify-between gap-2 text-xs num-tabular">
                <h2 className="text-sm font-semibold text-[#18181B]">
                  {isEn ? activeEditorial.chartTitleEn : activeEditorial.chartTitleZh}
                </h2>
                <span className="text-[#D94E1F] font-semibold shrink-0">
                  {isEn ? activeEditorial.chartPeakEn : activeEditorial.chartPeakZh}
                </span>
              </div>

              <div className="h-32 flex items-end gap-1.5 sm:gap-2 pt-2">
                {bars.map((b, idx) => {
                  const h = b.value > 0 ? Math.max(10, Math.round((b.value / maxBarV) * 76)) : 4;
                  const bg = b.value === 0 ? '#E6E5DF' : b.peak ? '#D94E1F' : '#27272A';
                  const title = b.unit ? `${b.label} · ${b.value.toLocaleString()} ${b.unit}` : `${b.label} · ${b.value}`;
                  const valText =
                    b.value <= 0
                      ? ''
                      : b.unit === '%'
                        ? `${b.value}%`
                        : bars.length >= 10 && b.value >= 1000
                          ? `${(b.value / 1000).toFixed(1)}k`
                          : String(b.value);
                  const maxWClass = bars.length >= 10 ? 'max-w-[18px]' : 'max-w-[28px]';
                  return (
                    <div
                      key={`${b.label}-${idx}`}
                      title={title}
                      className="flex-1 flex flex-col items-center gap-1.5 min-w-0"
                    >
                      <span
                        className={`text-[10px] num-tabular leading-none h-3 ${
                          b.peak ? 'text-[#D94E1F] font-semibold' : 'text-[#8A8A93]'
                        }`}
                      >
                        {valText}
                      </span>
                      <div
                        className={`w-full ${maxWClass} mx-auto rounded-[6px] transition-all duration-300`}
                        style={{ height: `${h}px`, backgroundColor: bg }}
                      />
                      <span className="text-[11px] text-[#8A8A93] num-tabular leading-none truncate max-w-full">
                        {b.label}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Canonical Z1–Z7 Power Zone Breakdown on Weekly & Monthly */}
              {(period === 'weekly' || period === 'monthly') && (() => {
                const zoneRows =
                  period === 'weekly' && weekly
                    ? resolveZoneRows(weekly.zoneSeconds, weekly.zoneDistribution)
                    : period === 'monthly' && monthly
                      ? resolveZoneRows(monthly.zoneSeconds)
                      : [];
                if (zoneRows.length === 0) return null;
                return (
                  <div className="pt-3 border-t border-[#F2F2EE] space-y-2.5">
                    <div className="flex items-center justify-between text-xs text-[#71717A]">
                      <span className="font-semibold">{pick('功率区间分布（Z1–Z7）', 'Power Zone Distribution (Z1–Z7)')}</span>
                      <span className="text-[#A1A1AA] num-tabular">FTP {profile.ftp}W</span>
                    </div>
                    {zoneRows.map((row) => (
                      <div key={row.zone} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-2 text-[#18181B] font-medium">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: ZONE_COLORS[row.zone] }}
                              aria-hidden="true"
                            />
                            <span>
                              {row.zone} · {getZoneLabel(row.zone, locale)}
                            </span>
                          </span>
                          <span className="text-[#71717A] num-tabular shrink-0">
                            {row.sec > 0 ? `${formatDuration(row.sec, locale)} (${row.pct}%)` : `${row.pct}%`}
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-[#F2F2EE] overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${Math.max(2, row.pct)}%`,
                              backgroundColor: ZONE_COLORS[row.zone],
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}

              {/* Signature Records & Peaks */}
              {activeEditorial.records.length > 0 && (
                <div className="pt-2 border-t border-[#F2F2EE]">
                  <div className="text-xs font-semibold text-[#71717A] mb-1.5">
                    {pick('代表作与峰值记录', 'Signature Rides & Peaks')}
                  </div>
                  <div className="divide-y divide-[#F2F2EE] text-xs num-tabular">
                    {activeEditorial.records.map((r, idx) => {
                      const clickable = Boolean(r.activityId && onSelectActivityId);
                      const inner = (
                        <>
                          <div className="min-w-0 flex items-baseline gap-2">
                            <span className="font-medium text-[#18181B] shrink-0">
                              {isEn ? r.labelEn : r.labelZh}
                            </span>
                            <span className="text-[#A1A1AA] truncate">
                              {isEn ? r.subEn : r.subZh}
                            </span>
                          </div>
                          <span className="font-semibold text-[#18181B] shrink-0">{r.valueText}</span>
                        </>
                      );
                      return clickable ? (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            analytics.track('periodic_review_record_click', {
                              period,
                              activityId: r.activityId!,
                            });
                            onSelectActivityId?.(r.activityId!);
                          }}
                          className="w-full py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#FAF9F6] -mx-2 px-2 rounded-[10px] transition-colors"
                        >
                          {inner}
                        </button>
                      ) : (
                        <div key={idx} className="py-2.5 flex items-center justify-between gap-3">
                          {inner}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Dual-source reconciliation note when both Strava-linked & ICU-only rides exist */}
              {activeEditorial.sourceNoteZh && (
                <div className="text-xs text-[#8A8A93] num-tabular pt-1">
                  {isEn ? activeEditorial.sourceNoteEn : activeEditorial.sourceNoteZh}
                </div>
              )}

              {/* Next-step action footer */}
              {period === 'weekly' && weekly && onOpenCalendarWeek && (
                <div className="pt-2 border-t border-[#F2F2EE] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-xs text-[#71717A] leading-relaxed">
                    {isEn ? weekly.nextWeekFocusEn : weekly.nextWeekFocusZh}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const nextStart = new Date(Date.parse(`${weekly.weekEnd}T00:00:00Z`) + 86_400_000)
                        .toISOString()
                        .slice(0, 10);
                      onOpenCalendarWeek(nextStart);
                    }}
                    className="btn-primary h-9 px-4 rounded-[10px] text-xs font-semibold shrink-0 whitespace-nowrap"
                  >
                    {pick('查看下周排课 →', 'Open Next Week →')}
                  </button>
                </div>
              )}

              {period === 'monthly' && monthly && onStart4WkBlock && (
                <div className="pt-2 border-t border-[#F2F2EE] flex items-center justify-between gap-3">
                  <div className="text-xs text-[#71717A]">
                    {monthly.comparison.weakestDimLabelZh
                      ? pick(
                          `优先突破：${monthly.comparison.weakestDimLabelZh}`,
                          `Top limiter: ${monthly.comparison.weakestDimLabelEn}`
                        )
                      : ''}
                  </div>
                  <button
                    type="button"
                    onClick={() => onStart4WkBlock(monthly.comparison.weakestDimKey || undefined)}
                    className="btn-primary h-9 px-4 rounded-[10px] text-xs font-semibold shrink-0 whitespace-nowrap"
                  >
                    {pick('前往 4 周提瓦 / 备赛 →', 'Open 4-Wk Build →')}
                  </button>
                </div>
              )}

              {period === 'daily' && daily && daily.nutrition.mealsCount >= 0 && (
                <div className="pt-2 border-t border-[#F2F2EE] grid grid-cols-3 gap-3 text-xs num-tabular">
                  <div>
                    <div className="text-[#A1A1AA]">{pick('碳水', 'Carbs')}</div>
                    <div className="font-semibold text-[#18181B] mt-0.5">
                      {daily.nutrition.consumedCarbG} / {daily.nutrition.targetCarbG}g
                    </div>
                  </div>
                  <div>
                    <div className="text-[#A1A1AA]">{pick('蛋白', 'Protein')}</div>
                    <div className="font-semibold text-[#18181B] mt-0.5">
                      {daily.nutrition.consumedProteinG} / {daily.nutrition.targetProteinG}g
                    </div>
                  </div>
                  <div>
                    <div className="text-[#A1A1AA]">{pick('脂肪', 'Fat')}</div>
                    <div className="font-semibold text-[#18181B] mt-0.5">
                      {daily.nutrition.consumedFatG} / {daily.nutrition.targetFatG}g
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Email Push Preferences Strip (Weekly & Daily tabs) */}
            {(period === 'weekly' || period === 'daily') && emailPrefs && (() => {
              const dailyEnabled =
                typeof emailPrefs.dailyEnabled === 'boolean'
                  ? emailPrefs.dailyEnabled
                  : emailPrefs.emailEnabled;
              return (
                <section className="bg-white rounded-[20px] p-5 space-y-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-8 h-8 rounded-[10px] bg-[#F7F7F5] flex items-center justify-center shrink-0">
                        <Mail className="w-4 h-4 text-[#18181B]" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#18181B]">
                          {pick('报告邮件推送', 'Email Reports')}
                        </div>
                        <div className="text-xs text-[#71717A] truncate num-tabular">
                          {emailPrefs.hasEmail && emailPrefs.emailMasked
                            ? `${emailPrefs.emailMasked}${!emailPrefs.providerConfigured ? pick(' · 发信通道待配置', ' · SMTP not configured') : ''}`
                            : pick('未绑定邮箱', 'No email bound')}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {(!emailPrefs.hasEmail || editingEmail) && (
                        <form onSubmit={handleSaveEmail} className="flex items-center gap-1.5">
                          <input
                            type="email"
                            required
                            value={emailInput}
                            onChange={(e) => setEmailInput(e.target.value)}
                            placeholder="you@example.com"
                            className="h-8 px-3 rounded-[9px] bg-[#F7F7F5] text-xs text-[#18181B] placeholder-[#A1A1AA] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25 w-44"
                          />
                          <button
                            type="submit"
                            disabled={savingEmail}
                            className="btn-primary h-8 px-3 rounded-[9px] text-xs font-medium disabled:opacity-50"
                          >
                            {pick('保存', 'Save')}
                          </button>
                        </form>
                      )}

                      {emailPrefs.hasEmail && !editingEmail && (
                        <>
                          <button
                            type="button"
                            onClick={() => setEditingEmail(true)}
                            className="btn-surface h-8 px-3 rounded-[9px] text-xs font-medium"
                          >
                            {pick('更换邮箱', 'Change')}
                          </button>
                          {period === 'weekly' && (
                            <button
                              type="button"
                              disabled={sendingTest || !emailPrefs.providerConfigured}
                              onClick={handleSendTestEmail}
                              className="btn-surface h-8 px-3 rounded-[9px] text-xs font-medium disabled:opacity-45"
                            >
                              {sendingTest ? pick('发送中…', 'Sending…') : pick('发送测试', 'Send Test')}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 pt-2.5 border-t border-[#F2F2EE]">
                    <div className="inline-flex items-center gap-2.5">
                      <span className="text-xs text-[#52525B] font-medium">
                        {pick('周报邮件', 'Weekly email')}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={emailPrefs.emailEnabled}
                        aria-label={pick('周报邮件推送开关', 'Toggle weekly email push')}
                        disabled={savingEmail}
                        onClick={handleToggleEmailEnabled}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                          emailPrefs.emailEnabled ? 'bg-[#D94E1F]' : 'bg-[#D4D4D8]'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                            emailPrefs.emailEnabled ? 'translate-x-5' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="inline-flex items-center gap-2.5">
                      <span className="text-xs text-[#52525B] font-medium">
                        {pick('骑后日报邮件', 'Post-ride daily email')}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={dailyEnabled}
                        aria-label={pick('骑后日报邮件推送开关', 'Toggle daily report email push')}
                        disabled={savingEmail}
                        onClick={handleToggleDailyEmailEnabled}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                          dailyEnabled ? 'bg-[#D94E1F]' : 'bg-[#D4D4D8]'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                            dailyEnabled ? 'translate-x-5' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {emailFeedback && (
                    <div
                      className={`flex items-center gap-1.5 text-xs ${
                        emailFeedback.tone === 'ok' ? 'text-[#15803D]' : 'text-[#B42318]'
                      }`}
                    >
                      {emailFeedback.tone === 'ok' ? (
                        <Check className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{emailFeedback.text}</span>
                    </div>
                  )}
                </section>
              );
            })()}
          </div>

          {/* ── RIGHT 5 COLS: Live WYSIWYG Swiss Editorial Poster Card ── */}
          {posterModel && (
            <div className="lg:col-span-5 space-y-3">
              <div
                className={`rounded-[20px] p-6 space-y-4 transition-colors ${
                  darkPoster ? 'bg-[#131417] text-[#F4F4F0]' : 'bg-white text-[#18181B]'
                }`}
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div
                      className={`text-xs font-medium num-tabular ${
                        darkPoster ? 'text-[#8A8F99]' : 'text-[#8A8A93]'
                      }`}
                    >
                      {posterModel.periodTitle}
                    </div>
                    <div className="text-lg font-bold tracking-tight mt-0.5 truncate">
                      {posterModel.displayName}
                    </div>
                  </div>
                  <div className="text-right num-tabular shrink-0">
                    <span
                      className={`inline-block px-2 py-0.5 rounded-[5px] text-white text-xs font-semibold ${
                        darkPoster ? 'bg-[#D94E1F]' : 'bg-[#18181B]'
                      }`}
                    >
                      {posterModel.personaTitle}
                    </span>
                    <div
                      className={`text-xs mt-1 ${
                        darkPoster ? 'text-[#9CA3AF]' : 'text-[#71717A]'
                      }`}
                    >
                      {posterModel.wKgLine}
                    </div>
                  </div>
                </div>

                {/* Editorial Praise Highlight */}
                <div
                  className={`rounded-[12px] p-3.5 space-y-1 ${
                    darkPoster ? 'bg-[#1B1D22]' : 'bg-[#FAF9F6]'
                  }`}
                >
                  <div
                    className={`text-xs font-semibold num-tabular ${
                      darkPoster ? 'text-[#E85A2A]' : 'text-[#D94E1F]'
                    }`}
                  >
                    {posterModel.rankLine}
                  </div>
                  <div className="text-xs leading-[1.6] font-medium">
                    {posterModel.highlightLine}
                  </div>
                </div>

                {/* Stacked Swiss Metrics */}
                <div
                  className={`divide-y num-tabular ${
                    darkPoster ? 'divide-[#23262D]' : 'divide-[#EFEFED]'
                  }`}
                >
                  {posterModel.metrics.map((m) => (
                    <div
                      key={m.label}
                      className="py-2.5 flex items-baseline justify-between gap-2 first:pt-0 last:pb-0"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`text-xs font-medium shrink-0 ${
                            darkPoster ? 'text-[#9CA3AF]' : 'text-[#71717A]'
                          }`}
                        >
                          {m.label}
                        </span>
                        {m.badge && (
                          <span
                            className={`px-1.5 py-0.5 rounded-[4px] text-xs font-semibold truncate ${
                              darkPoster
                                ? 'bg-[#1F2229] text-[#E85A2A]'
                                : 'bg-[#FCF2EE] text-[#D94E1F]'
                            }`}
                          >
                            {m.badge}
                          </span>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-2xl font-bold tracking-tight">{m.val}</span>
                        {m.unit && (
                          <span
                            className={`text-xs ml-1 ${
                              darkPoster ? 'text-[#8A8F99]' : 'text-[#8A8A93]'
                            }`}
                          >
                            {m.unit}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Middle Visual: 6D Mini Radar (42%) + Monochrome Rhythm Bars (58%) */}
                <div className="grid grid-cols-[42%_1fr] gap-3 pt-1">
                  {/* Left: 6D Hexagon Mini Radar */}
                  <div
                    className={`rounded-[12px] p-2.5 h-[128px] flex flex-col items-center justify-between ${
                      darkPoster ? 'bg-[#1B1D22]' : 'bg-[#FAF9F6]'
                    }`}
                  >
                    <svg
                      viewBox="0 0 138 96"
                      className="w-full h-[92px] block overflow-visible"
                      role="img"
                      aria-label={posterModel.radarPctLine}
                    >
                      {(() => {
                        const cx = 69;
                        const cy = 48;
                        const rOuter = 29;
                        const hexPts = (scale: number) =>
                          Array.from({ length: 6 }, (_, i) => {
                            const angle = (Math.PI / 3) * i - Math.PI / 2;
                            return `${(cx + Math.cos(angle) * rOuter * scale).toFixed(1)},${(cy + Math.sin(angle) * rOuter * scale).toFixed(1)}`;
                          }).join(' ');
                        const dims = posterModel.radarDimensions.slice(0, 6);
                        const dataPts =
                          dims.length === 6
                            ? dims
                                .map((d, i) => {
                                  const ratio = Math.max(0.14, Math.min(1, (d.percentile || 0) / 100));
                                  const angle = (Math.PI / 3) * i - Math.PI / 2;
                                  return `${(cx + Math.cos(angle) * rOuter * ratio).toFixed(1)},${(cy + Math.sin(angle) * rOuter * ratio).toFixed(1)}`;
                                })
                                .join(' ')
                            : '';
                        const gridColor = darkPoster ? '#2D313A' : '#E5E4DD';
                        const strokeColor = darkPoster ? '#E85A2A' : '#D94E1F';
                        const fillColor = darkPoster
                          ? 'rgba(232, 90, 42, 0.18)'
                          : 'rgba(217, 78, 31, 0.16)';
                        const labelColor = darkPoster ? '#8A8F99' : '#8A8A93';
                        return (
                          <>
                            <polygon points={hexPts(1)} fill="none" stroke={gridColor} strokeWidth="0.9" />
                            <polygon points={hexPts(0.55)} fill="none" stroke={gridColor} strokeWidth="0.85" />
                            {Array.from({ length: 6 }, (_, i) => {
                              const angle = (Math.PI / 3) * i - Math.PI / 2;
                              return (
                                <line
                                  key={i}
                                  x1={cx}
                                  y1={cy}
                                  x2={cx + Math.cos(angle) * rOuter}
                                  y2={cy + Math.sin(angle) * rOuter}
                                  stroke={gridColor}
                                  strokeWidth="0.6"
                                />
                              );
                            })}
                            {dataPts && (
                              <polygon
                                points={dataPts}
                                fill={fillColor}
                                stroke={strokeColor}
                                strokeWidth="1.75"
                                strokeLinejoin="round"
                              />
                            )}
                            {dims.map((d, i) => {
                              const angle = (Math.PI / 3) * i - Math.PI / 2;
                              const lx = cx + Math.cos(angle) * (rOuter + 10);
                              const ly = cy + Math.sin(angle) * (rOuter + 10);
                              const anchor =
                                i === 0 || i === 3 ? 'middle' : i === 1 || i === 2 ? 'start' : 'end';
                              const dy = i === 0 ? 1 : i === 3 ? 6 : 3;
                              const dx = i === 1 || i === 2 ? -1 : i === 4 || i === 5 ? 1 : 0;
                              return (
                                <text
                                  key={d.key}
                                  x={lx + dx}
                                  y={ly + dy}
                                  textAnchor={anchor}
                                  fill={labelColor}
                                  fontSize="9"
                                  fontWeight="500"
                                >
                                  {formatPosterRadarShortLabel(d, isEn)}
                                </text>
                              );
                            })}
                          </>
                        );
                      })()}
                    </svg>
                    <div
                      className={`text-[10px] font-semibold num-tabular leading-none truncate max-w-full ${
                        darkPoster ? 'text-[#E85A2A]' : 'text-[#D94E1F]'
                      }`}
                    >
                      {posterModel.radarPctLine}
                    </div>
                  </div>

                  {/* Right: Monochrome Training Rhythm Bars */}
                  <div className="h-[128px] flex flex-col justify-between min-w-0 py-0.5">
                    <div className="text-[11px] font-semibold truncate">
                      {posterModel.rhythmTitle}
                    </div>
                    {(() => {
                      const pBars = posterModel.bars;
                      const pMax = Math.max(1, ...pBars.map((b) => b.value || 0));
                      const gapCls = pBars.length >= 10 ? 'gap-1' : 'gap-1.5';
                      const maxWCls = pBars.length >= 10 ? 'max-w-[11px]' : 'max-w-[18px]';
                      return (
                        <div className={`flex items-end ${gapCls} flex-1 pt-2 pb-1`}>
                          {pBars.map((b, idx) => {
                            const isZero = !b.value || b.value <= 0;
                            const h = isZero ? 3 : Math.max(6, Math.round((b.value / pMax) * 56));
                            const barColor = isZero
                              ? darkPoster
                                ? '#23262D'
                                : '#E5E4DD'
                              : b.peak
                                ? darkPoster
                                  ? '#E85A2A'
                                  : '#D94E1F'
                                : darkPoster
                                  ? '#F4F4F0'
                                  : '#18181B';
                            return (
                              <div
                                key={`${b.label}-${idx}`}
                                className="flex-1 flex flex-col items-center gap-1 min-w-0"
                              >
                                <div
                                  className={`w-full ${maxWCls} mx-auto ${isZero ? 'rounded-[1.5px]' : 'rounded-[3px]'}`}
                                  style={{ height: `${h}px`, backgroundColor: barColor }}
                                />
                                <span
                                  className={`text-[8.5px] leading-none num-tabular truncate max-w-full ${
                                    b.peak
                                      ? darkPoster
                                        ? 'text-[#E85A2A] font-semibold'
                                        : 'text-[#D94E1F] font-semibold'
                                      : darkPoster
                                        ? 'text-[#8A8F99]'
                                        : 'text-[#8A8A93]'
                                  }`}
                                >
                                  {formatPosterBarLabel(b.label)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}
                    <div
                      className={`text-[10px] font-semibold num-tabular truncate leading-none ${
                        darkPoster ? 'text-[#E85A2A]' : 'text-[#D94E1F]'
                      }`}
                    >
                      {posterModel.rhythmHighlight}
                    </div>
                  </div>
                </div>

                {/* Conditional Earned PR Strip (ONLY rendered when genuine PRs / 90d bests exist) */}
                {posterModel.earnedPrTiles.length > 0 && (
                  <div className="space-y-2 pt-1 num-tabular">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold">{posterModel.earnedPrSectionTitle}</span>
                      <span className={darkPoster ? 'text-[#9CA3AF]' : 'text-[#71717A]'}>
                        {posterModel.earnedPrSectionMeta}
                      </span>
                    </div>
                    <div
                      className={`grid gap-2 ${
                        posterModel.earnedPrTiles.length === 1
                          ? 'grid-cols-1'
                          : posterModel.earnedPrTiles.length === 2
                            ? 'grid-cols-2'
                            : posterModel.earnedPrTiles.length === 3
                              ? 'grid-cols-3'
                              : 'grid-cols-2 sm:grid-cols-4'
                      }`}
                    >
                      {posterModel.earnedPrTiles.map((t) => (
                        <div
                          key={`${t.kind}-${t.windowLabel}`}
                          className={`rounded-[11px] px-2.5 py-2.5 min-w-0 ${
                            darkPoster ? 'bg-[#1B1D22]' : 'bg-[#FAF9F6]'
                          }`}
                        >
                          <div
                            className={`text-[10.5px] font-semibold truncate ${
                              t.highlight
                                ? darkPoster
                                  ? 'text-[#E85A2A]'
                                  : 'text-[#D94E1F]'
                                : darkPoster
                                  ? 'text-[#9CA3AF]'
                                  : 'text-[#71717A]'
                            }`}
                          >
                            {t.tag}
                          </div>
                          <div className="text-[17px] font-bold tracking-tight leading-tight mt-1 truncate">
                            {t.val}
                          </div>
                          <div
                            className={`text-[10px] truncate mt-0.5 ${
                              darkPoster ? 'text-[#8A8F99]' : 'text-[#8A8A93]'
                            }`}
                          >
                            {t.sub}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Signature Rides Inside Poster */}
                {posterModel.records.length > 0 && (
                  <div
                    className={`pt-3 border-t space-y-1.5 text-xs num-tabular ${
                      darkPoster ? 'border-[#23262D]' : 'border-[#EFEFED]'
                    }`}
                  >
                    {posterModel.records.map((r, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2">
                        <span
                          className={`truncate ${
                            darkPoster ? 'text-[#9CA3AF]' : 'text-[#71717A]'
                          }`}
                        >
                          {isEn ? `${r.labelEn} · ${r.subEn}` : `${r.labelZh} · ${r.subZh}`}
                        </span>
                        <span className="font-semibold shrink-0">{r.valueText}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Footer + Real Scannable QR Code */}
                <div
                  className={`pt-3 border-t flex items-center justify-between gap-3 text-xs num-tabular ${
                    darkPoster ? 'border-[#23262D]' : 'border-[#EFEFED]'
                  }`}
                >
                  <div>
                    <div className="font-bold tracking-tight">CyclingHub</div>
                    <div className={darkPoster ? 'text-[#8A8F99]' : 'text-[#8A8A93]'}>
                      hub.cycline.top
                    </div>
                  </div>
                  {realQrSvg && (
                    <div className="w-11 h-11 rounded-[6px] bg-white p-1 shrink-0">
                      <svg
                        viewBox={`0 0 ${realQrSvg.viewBoxSize} ${realQrSvg.viewBoxSize}`}
                        className="w-full h-full block"
                        role="img"
                        aria-label="https://hub.cycline.top"
                      >
                        <path d={realQrSvg.pathD} fill="#18181B" />
                      </svg>
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs font-semibold">
                <button
                  type="button"
                  disabled={exportingPoster}
                  onClick={handleExportPoster}
                  className="h-10 rounded-[12px] bg-[#D94E1F] text-white hover:bg-[#C24116] transition-colors disabled:opacity-50"
                >
                  {exportingPoster ? pick('生成中…', 'Saving…') : pick('保存战报图片', 'Save Poster')}
                </button>
                <button
                  type="button"
                  onClick={handleCopyText}
                  className="h-10 rounded-[12px] bg-[#EFEFED] text-[#18181B] hover:bg-[#E5E5E0] transition-colors"
                >
                  {copiedText ? pick('✓ 已复制', '✓ Copied') : pick('复制文字小结', 'Copy Summary')}
                </button>
              </div>

              {posterFeedback && (
                <div className="text-xs text-[#71717A] text-center">{posterFeedback}</div>
              )}

              {wechatPreviewUrl && (
                <div className="rounded-[16px] bg-white p-3 space-y-2">
                  <div className="text-xs text-[#52525B]">
                    {pick('微信内请长按下方图片保存或发送', 'Long-press the image below to save or share in WeChat')}
                  </div>
                  <img
                    src={wechatPreviewUrl}
                    alt={posterModel.periodTitle}
                    className="w-full h-auto rounded-[12px] block"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
