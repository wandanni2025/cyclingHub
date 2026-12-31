import { useCallback, useEffect, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import { ChevronLeft, ChevronRight, Download, Mail, Check, AlertCircle } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { useI18n } from '../i18n';
import {
  ZONE_COLORS,
  formatDuration,
  getZoneLabel,
  type AthleteProfile,
  type DailyReviewPayload,
  type HexagonDimensionKey,
  type MonthlyReviewPayload,
  type PeriodicReviewPeriod,
  type WeeklyEmailPrefsPayload,
  type WeeklyReviewPayload,
  type Zone,
} from '../types';

const ORDERED_ZONES: Zone[] = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'];

function resolveWeeklyZoneRows(weekly: WeeklyReviewPayload): Array<{
  zone: Zone;
  sec: number;
  pct: number;
}> {
  const raw = weekly.zoneSeconds;
  if (raw) {
    const total = ORDERED_ZONES.reduce((s, z) => s + (raw[z] || 0), 0);
    if (total > 0) {
      return ORDERED_ZONES.map((z) => {
        const sec = Math.round(raw[z] || 0);
        return { zone: z, sec, pct: Math.round((sec / total) * 100) };
      }).filter((r) => r.sec >= 15);
    }
  }
  // Backwards-compatible fallback when older cached response only has 3-band percentages
  const fallback: Array<{ zone: Zone; pct: number; sec: number }> = [
    { zone: 'Z2', pct: weekly.zoneDistribution.lowPct, sec: weekly.zoneDistribution.lowSec ?? 0 },
    { zone: 'Z4', pct: weekly.zoneDistribution.thresholdPct, sec: weekly.zoneDistribution.thresholdSec ?? 0 },
    { zone: 'Z5', pct: weekly.zoneDistribution.highPct, sec: weekly.zoneDistribution.highSec ?? 0 },
  ];
  return fallback.filter((r) => r.pct > 0 || r.sec > 0);
}

interface PeriodicReviewPanelProps {
  profile: AthleteProfile;
  initialPeriod?: PeriodicReviewPeriod;
  initialWeekKey?: string;
  initialDate?: string;
  initialMonthKey?: string;
  requestNonce?: number;
  refreshKey?: number;
  onSelectActivityId?: (activityId: string) => void;
  onOpenCalendarWeek?: (weekStart: string) => void;
  onStart4WkBlock?: (limiter?: HexagonDimensionKey) => void;
  onEmailBound?: () => void;
}

function formatDeltaPct(pct: number | null, prefix: string): string | null {
  if (pct === null || !Number.isFinite(pct)) return null;
  const sign = pct > 0 ? '+' : '';
  return `${prefix} ${sign}${pct}%`;
}

function formatShortFeel(feel: string | null | undefined, isEn: boolean): string | null {
  if (!feel) return null;
  if (feel === 'fresh') return isEn ? 'Fresh' : '轻松';
  if (feel === 'normal') return isEn ? 'Normal' : '正常';
  if (feel === 'heavy') return isEn ? 'Heavy' : '发沉';
  return null;
}

function ProgressBar({ value, target, color = '#18181B' }: { value: number; target: number; color?: string }) {
  const pct = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0;
  return (
    <div className="h-1.5 rounded-full bg-[#EFEFED] overflow-hidden">
      <div
        className="h-full rounded-full transition-all duration-300"
        style={{ width: `${pct}%`, backgroundColor: pct > 110 ? '#D94E1F' : color }}
      />
    </div>
  );
}

export function PeriodicReviewPanel({
  profile,
  initialPeriod = 'weekly',
  initialWeekKey,
  initialDate,
  initialMonthKey,
  requestNonce = 0,
  refreshKey = 0,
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

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [daily, setDaily] = useState<DailyReviewPayload | null>(null);
  const [weekly, setWeekly] = useState<WeeklyReviewPayload | null>(null);
  const [monthly, setMonthly] = useState<MonthlyReviewPayload | null>(null);
  const [emailPrefs, setEmailPrefs] = useState<WeeklyEmailPrefsPayload | null>(null);

  const [emailInput, setEmailInput] = useState('');
  const [editingEmail, setEditingEmail] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [exportingPoster, setExportingPoster] = useState(false);
  const [posterFeedback, setPosterFeedback] = useState<string | null>(null);
  const posterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!requestNonce) return;
    setPeriod(initialPeriod);
    if (initialWeekKey) setTargetWeek(initialWeekKey);
    if (initialDate) setTargetDate(initialDate);
    if (initialMonthKey) setTargetMonth(initialMonthKey);
  }, [requestNonce, initialPeriod, initialWeekKey, initialDate, initialMonthKey]);

  const loadReview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getPeriodicReview({
        period,
        date: period === 'daily' ? targetDate : undefined,
        week: period === 'weekly' ? targetWeek : undefined,
        month: period === 'monthly' ? targetMonth : undefined,
      });
      setEmailPrefs(res.emailPrefs);
      if (period === 'daily' && res.daily) {
        setDaily(res.daily);
        if (!targetDate) setTargetDate(res.daily.date);
      } else if (period === 'weekly' && res.weekly) {
        setWeekly(res.weekly);
        if (!targetWeek) setTargetWeek(res.weekly.weekKey);
      } else if (period === 'monthly' && res.monthly) {
        setMonthly(res.monthly);
        if (!targetMonth) setTargetMonth(res.monthly.monthKey);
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
  }, [period, targetDate, targetWeek, targetMonth, pick]);

  useEffect(() => {
    void loadReview();
  }, [loadReview, refreshKey, profile.ftp, profile.weightKg]);

  const handlePeriodSwitch = (next: PeriodicReviewPeriod) => {
    if (next === period) return;
    analytics.track('periodic_review_period_switch', { from: period, to: next });
    setPeriod(next);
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

  const handleExportPoster = async () => {
    if (!weekly || !posterRef.current || exportingPoster) return;
    setExportingPoster(true);
    setPosterFeedback(null);
    try {
      if ((document as any).fonts?.ready) {
        await (document as any).fonts.ready.catch(() => {});
      }
      const dataUrl = await toPng(posterRef.current, {
        width: 720,
        height: 920,
        pixelRatio: 2,
        cacheBust: true,
        backgroundColor: '#F7F7F5',
      });
      const link = document.createElement('a');
      link.download = `cyclinghub-${weekly.weekKey}.png`;
      link.href = dataUrl;
      link.click();
      analytics.track('weekly_report_poster_export', { weekKey: weekly.weekKey });
      setPosterFeedback(pick('已下载周报图片', 'Weekly card downloaded'));
    } catch {
      setPosterFeedback(pick('图片导出失败，请重试', 'Export failed, please retry'));
    } finally {
      setExportingPoster(false);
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
      setEmailFeedback({ tone: 'err', text: err?.message || pick('邮箱格式无效或已被占用', 'Invalid or taken email') });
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
        ? (monthly ? (isEn ? monthly.labelEn : monthly.labelZh) : targetMonth || '—')
        : (weekly ? (isEn ? weekly.labelEn : weekly.labelZh).replace(/^(?:周报|Weekly)\s*·\s*/, '') : targetWeek || '—');

  const canGoNext =
    period === 'daily'
      ? Boolean(daily?.canGoNext)
      : period === 'monthly'
        ? Boolean(monthly?.canGoNext)
        : Boolean(weekly?.canGoNext);

  const activeIdx = period === 'daily' ? 0 : period === 'weekly' ? 1 : 2;

  return (
    <div className="space-y-5">
      {/* Period Switcher & Cycle Stepper */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={pick('复盘周期维度', 'Review granularity')}
          className="segmented-track relative inline-grid grid-cols-3 p-[3px] rounded-[10px] h-9 items-center text-xs select-none shrink-0"
        >
          <span
            aria-hidden="true"
            style={{ transform: `translateX(${activeIdx * 100}%)` }}
            className="pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] w-[calc((100%-6px)/3)] rounded-[8px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          />
          {(['daily', 'weekly', 'monthly'] as const).map((p) => {
            const active = period === p;
            const label =
              p === 'daily'
                ? pick('日复盘', 'Daily')
                : p === 'weekly'
                  ? pick('周报', 'Weekly')
                  : pick('月度 / 4周', 'Monthly');
            return (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handlePeriodSwitch(p)}
                className={`relative z-10 h-full px-3.5 rounded-[8px] font-medium whitespace-nowrap transition-colors ${
                  active ? 'text-[#18181B]' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center gap-2 px-3 h-9 rounded-[10px] bg-white text-[13px] num-tabular">
            <button
              type="button"
              onClick={() => (period === 'daily' ? shiftDaily(-1) : period === 'monthly' ? shiftMonthly(-1) : shiftWeekly(-1))}
              aria-label={pick('上一周期', 'Previous period')}
              className="text-[#A1A1AA] hover:text-[#18181B] p-0.5"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-semibold text-[#18181B] min-w-[104px] text-center">{currentRangeLabel}</span>
            <button
              type="button"
              disabled={!canGoNext}
              onClick={() => (period === 'daily' ? shiftDaily(1) : period === 'monthly' ? shiftMonthly(1) : shiftWeekly(1))}
              aria-label={pick('下一周期', 'Next period')}
              className="text-[#A1A1AA] hover:text-[#18181B] p-0.5 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {period === 'weekly' && weekly && (
            <button
              type="button"
              disabled={exportingPoster}
              onClick={handleExportPoster}
              className="btn-surface h-9 px-3.5 rounded-[10px] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingPoster ? pick('生成中…', 'Saving…') : pick('保存周报卡', 'Save Card')}</span>
            </button>
          )}
        </div>
      </section>

      {posterFeedback && (
        <div className="px-4 py-2.5 rounded-[12px] bg-white text-xs text-[#18181B]">{posterFeedback}</div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-[14px] bg-[#FEF2F0] text-[#B42318] text-xs flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => void loadReview()} className="font-semibold underline">
            {pick('重试', 'Retry')}
          </button>
        </div>
      )}

      {loading && !daily && !weekly && !monthly ? (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="bg-white rounded-[20px] p-5 space-y-2.5">
              <div className="skeleton-block h-3 w-16" />
              <div className="skeleton-block h-7 w-20" />
              <div className="skeleton-block h-3 w-14" />
            </div>
          ))}
        </div>
      ) : null}

      {/* ── ① WEEKLY REPORT ─────────────────────────────── */}
      {period === 'weekly' && weekly && (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-65' : 'opacity-100'}`}>
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5 sm:gap-4">
            <div className="bg-white rounded-[20px] p-5">
              <div className="text-xs text-[#A1A1AA]">{pick('骑行场次', 'Rides')}</div>
              <div className="mt-2.5 text-[28px] font-bold text-[#18181B] num-tabular leading-none">
                {weekly.ridesCount}
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                {isEn ? `prev ${weekly.prevRidesCount}` : `上周 ${weekly.prevRidesCount}`}
              </div>
            </div>

            <div className="bg-white rounded-[20px] p-5">
              <div className="text-xs text-[#A1A1AA]">{pick('总时长', 'Duration')}</div>
              <div className="mt-2.5 flex items-baseline gap-1 num-tabular">
                <span className="text-[28px] font-bold text-[#18181B] leading-none">
                  {(weekly.durationSec / 3600).toFixed(1)}
                </span>
                <span className="text-xs text-[#8A8A93]">h</span>
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                {formatDeltaPct(weekly.durationDeltaPct, isEn ? 'vs prev' : 'vs 上周') ||
                  `${Math.round(weekly.distanceKm)}km`}
              </div>
            </div>

            <div className="bg-white rounded-[20px] p-5">
              <div className="text-xs text-[#A1A1AA]">{pick('总负荷 TSS', 'Total TSS')}</div>
              <div className="mt-2.5 text-[28px] font-bold text-[#18181B] num-tabular leading-none">
                {weekly.totalTss}
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                {weekly.totalKj.toLocaleString()} kJ
                {formatDeltaPct(weekly.tssDeltaPct, '') ? ` · ${formatDeltaPct(weekly.tssDeltaPct, '')!.trim()}` : ''}
              </div>
            </div>

            <div className="bg-white rounded-[20px] p-5">
              <div className="text-xs text-[#A1A1AA]">{pick('课表达成', 'Planned')}</div>
              <div className="mt-2.5 text-[28px] font-bold text-[#18181B] num-tabular leading-none">
                {weekly.totalPlannedCount > 0
                  ? `${weekly.completedPlannedCount}/${weekly.totalPlannedCount}`
                  : '—'}
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                {weekly.totalPlannedCount > 0
                  ? `${Math.round((weekly.completedPlannedCount / weekly.totalPlannedCount) * 100)}%`
                  : pick('无排课', 'None')}
              </div>
            </div>

            <div className="bg-white rounded-[20px] p-5 col-span-2 sm:col-span-1">
              <div className="text-xs text-[#A1A1AA]">{pick('力量训练', 'Strength')}</div>
              <div className="mt-2.5 flex items-baseline gap-1 num-tabular">
                <span className="text-[28px] font-bold text-[#18181B] leading-none">
                  {weekly.strengthCount}
                </span>
                <span className="text-xs text-[#8A8A93]">{pick('次', 'x')}</span>
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                ↗{weekly.elevationM.toLocaleString()}m
              </div>
            </div>
          </section>

          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Power & Execution Highlights */}
            <div className="lg:col-span-7 bg-white rounded-[20px] p-6 space-y-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#18181B]">
                  {pick('功率与执行亮点', 'Power & Execution')}
                </h2>
                {weekly.maxNpWatts !== null && (
                  <span className="text-xs text-[#52525B] num-tabular">
                    {pick('最高 NP', 'Peak NP')}{' '}
                    <strong className="text-[#18181B] font-semibold">{weekly.maxNpWatts}W</strong>
                  </span>
                )}
              </div>

              {/* Canonical Z1–Z7 Power Zone Distribution (aligned with WorkoutBarChart ZONE_COLORS) */}
              {(() => {
                const zoneRows = resolveWeeklyZoneRows(weekly);
                if (zoneRows.length === 0) return null;
                return (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between text-[11px] text-[#71717A]">
                      <span className="font-medium">{pick('功率区间分布', 'Power Zone Distribution')}</span>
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

              {weekly.peakHighlights.length > 0 ? (
                <div className="divide-y divide-[#F2F2EE]">
                  {weekly.peakHighlights.map((item, idx) => (
                    <div key={idx} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-[#18181B]">{isEn ? item.labelEn : item.labelZh}</div>
                        {item.rideName && (
                          <div className="text-[11px] text-[#A1A1AA] truncate mt-0.5">{item.rideName}</div>
                        )}
                      </div>
                      <span className="font-semibold text-[#18181B] num-tabular shrink-0">{item.valueText}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-[#A1A1AA] py-2">{pick('本周暂无功率亮点', 'No rides this week')}</div>
              )}

              {(weekly.nutritionSummary.loggedDays > 0 || weekly.nutritionSummary.feelCount > 0) && (
                <div className="pt-3 border-t border-[#F2F2EE] grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs num-tabular">
                  {weekly.nutritionSummary.loggedDays > 0 && (
                    <div>
                      <div className="text-[#A1A1AA] text-[11px]">{pick('饮食记录天数', 'Logged Days')}</div>
                      <div className="font-semibold text-[#18181B] mt-0.5">
                        {weekly.nutritionSummary.loggedDays}/7
                      </div>
                    </div>
                  )}
                  {weekly.nutritionSummary.avgKcal !== null && (
                    <div>
                      <div className="text-[#A1A1AA] text-[11px]">{pick('日均摄入', 'Avg kcal')}</div>
                      <div className="font-semibold text-[#18181B] mt-0.5">
                        {weekly.nutritionSummary.avgKcal}
                        {weekly.nutritionSummary.avgTargetKcal
                          ? ` / ${weekly.nutritionSummary.avgTargetKcal}`
                          : ''}
                      </div>
                    </div>
                  )}
                  {weekly.nutritionSummary.feelCount > 0 && (
                    <div>
                      <div className="text-[#A1A1AA] text-[11px]">{pick('骑后体感', 'Feel Check-ins')}</div>
                      <div className="font-semibold text-[#18181B] mt-0.5">
                        {weekly.nutritionSummary.feelCount}
                        {weekly.nutritionSummary.soreCount > 0
                          ? pick(`（发沉 ${weekly.nutritionSummary.soreCount}）`, ` (${weekly.nutritionSummary.soreCount} heavy)`)
                          : ''}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Summary & Next-Week Focus */}
            <div className="lg:col-span-5 bg-white rounded-[20px] p-6 flex flex-col justify-between gap-5">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[#18181B]">
                    {pick('本周结论与下周重点', 'Summary & Next Week')}
                  </h2>
                  {weekly.tsb !== null && (
                    <span className="text-[11px] font-medium text-[#71717A] num-tabular">
                      CTL {weekly.ctl} · TSB {weekly.tsb >= 0 ? `+${weekly.tsb}` : weekly.tsb}
                    </span>
                  )}
                </div>

                <p className="text-[13.5px] leading-[1.7] text-[#27272A]">
                  {isEn ? weekly.focusSummaryEn : weekly.focusSummaryZh}
                </p>

                <div className="rounded-[14px] bg-[#FAF9F6] p-4 space-y-1.5">
                  <div className="text-[11px] font-semibold text-[#D94E1F]">
                    {pick('下周重点', 'Next Week Focus')}
                  </div>
                  <p className="text-[13px] leading-[1.65] text-[#3F3F46]">
                    {isEn ? weekly.nextWeekFocusEn : weekly.nextWeekFocusZh}
                  </p>
                </div>
              </div>

              {onOpenCalendarWeek && (
                <button
                  type="button"
                  onClick={() => {
                    const nextStart = new Date(Date.parse(`${weekly.weekEnd}T00:00:00Z`) + 86_400_000)
                      .toISOString()
                      .slice(0, 10);
                    onOpenCalendarWeek(nextStart);
                  }}
                  className="btn-primary h-10 px-4 rounded-[12px] text-xs font-semibold w-full"
                >
                  {pick('查看下周排课 →', 'Open Next Week →')}
                </button>
              )}
            </div>
          </section>

          {/* Email Auto-Push Preferences Strip */}
          {emailPrefs && (
            <section className="bg-white rounded-[20px] p-5 sm:p-6 space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-[10px] bg-[#F7F7F5] flex items-center justify-center shrink-0">
                    <Mail className="w-4 h-4 text-[#18181B]" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#18181B]">
                      {pick('周报邮件推送', 'Weekly Email Push')}
                    </div>
                    <div className="text-[11px] text-[#71717A] truncate num-tabular">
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
                        placeholder={pick('输入接收邮箱', 'you@example.com')}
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
                      <button
                        type="button"
                        disabled={sendingTest || !emailPrefs.providerConfigured}
                        onClick={handleSendTestEmail}
                        className="btn-surface h-8 px-3 rounded-[9px] text-xs font-medium disabled:opacity-45"
                      >
                        {sendingTest ? pick('发送中…', 'Sending…') : pick('发送测试周报', 'Send Test')}
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    role="switch"
                    aria-checked={emailPrefs.emailEnabled}
                    aria-label={pick('周报邮件推送开关', 'Toggle weekly email push')}
                    disabled={savingEmail}
                    onClick={handleToggleEmailEnabled}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                      emailPrefs.emailEnabled ? 'bg-[#D94E1F]' : 'bg-[#D4D4D8]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                        emailPrefs.emailEnabled ? 'translate-x-6' : 'translate-x-1'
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
          )}

          {/* Offscreen PNG Export Poster Node (Swiss Editorial Light 720x920) */}
          <div className="fixed -left-[9999px] top-0 pointer-events-none" aria-hidden="true">
            <div
              ref={posterRef}
              style={{ width: 720, height: 920 }}
              className="bg-[#F7F7F5] p-10 flex flex-col justify-between text-[#18181B]"
            >
              <div className="flex items-center justify-between border-b border-[#E5E4DF] pb-5">
                <span className="font-display text-2xl font-bold tracking-tight">CyclingHub</span>
                <span className="text-sm text-[#71717A] num-tabular">
                  {weekly.weekStart.slice(5).replace('-', '.')} – {weekly.weekEnd.slice(5).replace('-', '.')}
                </span>
              </div>

              <div className="space-y-7 my-auto">
                <div>
                  <div className="text-sm font-semibold text-[#D94E1F]">{profile.nickname}</div>
                  <div className="font-editorial text-5xl font-bold mt-2 tracking-tight">
                    {isEn ? 'Weekly Report' : '每周训练周报'}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="bg-white rounded-[20px] p-6">
                    <div className="text-sm text-[#A1A1AA]">{isEn ? 'Rides' : '骑行场次'}</div>
                    <div className="text-5xl font-bold num-tabular mt-2">{weekly.ridesCount}</div>
                  </div>
                  <div className="bg-white rounded-[20px] p-6">
                    <div className="text-sm text-[#A1A1AA]">{isEn ? 'Duration' : '总时长'}</div>
                    <div className="text-5xl font-bold num-tabular mt-2">
                      {(weekly.durationSec / 3600).toFixed(1)}
                      <span className="text-2xl text-[#8A8A93] ml-1">h</span>
                    </div>
                  </div>
                  <div className="bg-white rounded-[20px] p-6">
                    <div className="text-sm text-[#A1A1AA]">TSS</div>
                    <div className="text-5xl font-bold num-tabular mt-2">{weekly.totalTss}</div>
                  </div>
                  <div className="bg-white rounded-[20px] p-6">
                    <div className="text-sm text-[#A1A1AA]">{isEn ? 'Planned' : '课表达成'}</div>
                    <div className="text-5xl font-bold num-tabular mt-2">
                      {weekly.totalPlannedCount > 0
                        ? `${weekly.completedPlannedCount}/${weekly.totalPlannedCount}`
                        : '—'}
                    </div>
                  </div>
                </div>

                <div className="bg-white rounded-[20px] p-6 space-y-4">
                  {(() => {
                    const posterZones = resolveWeeklyZoneRows(weekly);
                    if (posterZones.length === 0) return null;
                    return (
                      <div className="space-y-2.5">
                        <div className="h-3 rounded-full bg-[#F2F2EE] overflow-hidden flex">
                          {posterZones.map((row) => (
                            <div
                              key={row.zone}
                              className="h-full"
                              style={{ width: `${row.pct}%`, backgroundColor: ZONE_COLORS[row.zone] }}
                            />
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#52525B] num-tabular">
                          {posterZones.map((row) => (
                            <span key={row.zone} className="inline-flex items-center gap-1.5">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: ZONE_COLORS[row.zone] }}
                              />
                              {row.zone} {getZoneLabel(row.zone, locale)} {row.pct}%
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                  <div className="text-base leading-relaxed text-[#27272A]">
                    {isEn ? weekly.focusSummaryEn : weekly.focusSummaryZh}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-[#E5E4DF] pt-5 text-xs text-[#71717A] num-tabular">
                <span>hub.cycline.top</span>
                <span>FTP {profile.ftp}W · {profile.weightKg}kg</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── ② DAILY REVIEW ──────────────────────────────── */}
      {period === 'daily' && daily && (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-65' : 'opacity-100'}`}>
          <div className="bg-white rounded-[20px] p-5 sm:p-6 flex items-center justify-between gap-3 flex-wrap">
            <div className="font-semibold text-[#18181B] text-sm sm:text-base">
              {isEn ? daily.headlineEn : daily.headlineZh}
            </div>
            {daily.totalPlannedCount > 0 && (
              <span className="text-xs font-medium text-[#52525B] num-tabular">
                {pick('课表核销', 'Planned')} {daily.completedPlannedCount}/{daily.totalPlannedCount}
              </span>
            )}
          </div>

          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 space-y-4">
              {daily.rides.length > 0 ? (
                daily.rides.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onSelectActivityId?.(r.id)}
                    className="w-full text-left bg-white hover:bg-[#FCFCFA] rounded-[20px] p-5 sm:p-6 space-y-3 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="font-semibold text-[#18181B] text-sm leading-snug">{r.name}</div>
                      <span className="text-xs font-semibold text-[#D94E1F] num-tabular shrink-0">
                        {r.tss} TSS
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-2 text-xs num-tabular">
                      <div>
                        <div className="text-[#A1A1AA] text-[11px]">{pick('时长', 'Time')}</div>
                        <div className="font-semibold text-[#18181B] mt-0.5">{formatDuration(r.movingSec, locale)}</div>
                      </div>
                      <div>
                        <div className="text-[#A1A1AA] text-[11px]">Avg / NP</div>
                        <div className="font-semibold text-[#18181B] mt-0.5">{r.avgWatts} / {r.npWatts}W</div>
                      </div>
                      <div>
                        <div className="text-[#A1A1AA] text-[11px]">IF</div>
                        <div className="font-semibold text-[#18181B] mt-0.5">{r.intensityFactor.toFixed(2)}</div>
                      </div>
                      <div>
                        <div className="text-[#A1A1AA] text-[11px]">{pick('体感', 'Feel')}</div>
                        <div className="font-semibold text-[#18181B] mt-0.5">
                          {formatShortFeel(r.feel, isEn) || (r.rpe ? `RPE ${r.rpe}` : '—')}
                        </div>
                      </div>
                    </div>
                    {r.aiReviewSummary && (
                      <p className="text-xs leading-relaxed text-[#52525B] pt-2 border-t border-[#F2F2EE]">
                        {r.aiReviewSummary}
                      </p>
                    )}
                  </button>
                ))
              ) : (
                <div className="bg-white rounded-[20px] p-6 text-xs text-[#A1A1AA]">
                  {pick('当日无骑行记录', 'No rides logged on this day')}
                </div>
              )}

              {daily.plannedEntries.length > 0 && (
                <div className="bg-white rounded-[20px] p-5 sm:p-6 space-y-2.5">
                  <div className="text-xs font-semibold text-[#18181B]">{pick('计划课表', 'Planned Workouts')}</div>
                  <div className="divide-y divide-[#F2F2EE]">
                    {daily.plannedEntries.map((p) => (
                      <div key={p.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                        <span className="text-[#18181B] truncate">{p.title}</span>
                        <span
                          className={`font-medium shrink-0 num-tabular ${
                            p.status === 'completed' ? 'text-[#15803D]' : 'text-[#A1A1AA]'
                          }`}
                        >
                          {p.status === 'completed'
                            ? pick('已完成', 'Done')
                            : `${formatDuration(p.durationSec, locale)} · ${p.estimatedTss} TSS`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {daily.strengthActivities.length > 0 && (
                <div className="bg-white rounded-[20px] p-5 sm:p-6 space-y-2">
                  <div className="text-xs font-semibold text-[#18181B]">{pick('力量训练', 'Strength')}</div>
                  {daily.strengthActivities.map((s) => (
                    <div key={s.id} className="flex items-center justify-between text-xs num-tabular">
                      <span className="text-[#27272A]">{s.name}</span>
                      <span className="text-[#71717A]">
                        {s.durationMin}m{s.rpe ? ` · RPE ${s.rpe}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-5 bg-white rounded-[20px] p-5 sm:p-6 space-y-4 self-start">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#18181B]">{pick('当日营养达成', 'Daily Fueling')}</span>
                <span className="text-[#71717A] num-tabular">
                  {daily.nutrition.consumedKcal} / {daily.nutrition.targetKcal} kcal
                </span>
              </div>
              <ProgressBar value={daily.nutrition.consumedKcal} target={daily.nutrition.targetKcal} color="#18181B" />

              <div className="space-y-3 pt-1 text-xs num-tabular">
                <div className="space-y-1">
                  <div className="flex justify-between text-[#52525B]">
                    <span>{pick('碳水', 'Carbs')}</span>
                    <span>{daily.nutrition.consumedCarbG} / {daily.nutrition.targetCarbG}g</span>
                  </div>
                  <ProgressBar value={daily.nutrition.consumedCarbG} target={daily.nutrition.targetCarbG} color="#D94E1F" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[#52525B]">
                    <span>{pick('蛋白', 'Protein')}</span>
                    <span>{daily.nutrition.consumedProteinG} / {daily.nutrition.targetProteinG}g</span>
                  </div>
                  <ProgressBar value={daily.nutrition.consumedProteinG} target={daily.nutrition.targetProteinG} color="#18181B" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[#52525B]">
                    <span>{pick('脂肪', 'Fat')}</span>
                    <span>{daily.nutrition.consumedFatG} / {daily.nutrition.targetFatG}g</span>
                  </div>
                  <ProgressBar value={daily.nutrition.consumedFatG} target={daily.nutrition.targetFatG} color="#71717A" />
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ── ③ MONTHLY / 4-WEEK REVIEW ───────────────────── */}
      {period === 'monthly' && monthly && (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-65' : 'opacity-100'}`}>
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5 sm:gap-4">
            <div className="bg-white rounded-[20px] p-5">
              <div className="text-xs text-[#A1A1AA]">{pick('活跃天数', 'Active Days')}</div>
              <div className="mt-2.5 text-[28px] font-bold text-[#18181B] num-tabular leading-none">
                {monthly.activeDays}
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                {isEn ? `${monthly.ridesCount} rides` : `${monthly.ridesCount} 场骑行`}
              </div>
            </div>
            <div className="bg-white rounded-[20px] p-5">
              <div className="text-xs text-[#A1A1AA]">{pick('总时长', 'Duration')}</div>
              <div className="mt-2.5 flex items-baseline gap-1 num-tabular">
                <span className="text-[28px] font-bold text-[#18181B] leading-none">
                  {(monthly.durationSec / 3600).toFixed(1)}
                </span>
                <span className="text-xs text-[#8A8A93]">h</span>
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                {pick(`力量 ${monthly.strengthCount} 次`, `${monthly.strengthCount} strength`)}
              </div>
            </div>
            <div className="bg-white rounded-[20px] p-5">
              <div className="text-xs text-[#A1A1AA]">{pick('总里程', 'Distance')}</div>
              <div className="mt-2.5 flex items-baseline gap-1 num-tabular">
                <span className="text-[28px] font-bold text-[#18181B] leading-none">
                  {Math.round(monthly.distanceKm)}
                </span>
                <span className="text-xs text-[#8A8A93]">km</span>
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                ↗{monthly.elevationM.toLocaleString()}m
              </div>
            </div>
            <div className="bg-white rounded-[20px] p-5">
              <div className="text-xs text-[#A1A1AA]">{pick('总负荷 TSS', 'Total TSS')}</div>
              <div className="mt-2.5 text-[28px] font-bold text-[#18181B] num-tabular leading-none">
                {monthly.totalTss}
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                {monthly.totalKj.toLocaleString()} kJ
              </div>
            </div>
            <div className="bg-white rounded-[20px] p-5 col-span-2 sm:col-span-1">
              <div className="text-xs text-[#A1A1AA]">{pick('完课率', 'Completion')}</div>
              <div className="mt-2.5 text-[28px] font-bold text-[#18181B] num-tabular leading-none">
                {monthly.totalPlannedCount > 0
                  ? `${Math.round((monthly.completedPlannedCount / monthly.totalPlannedCount) * 100)}%`
                  : '—'}
              </div>
              <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                {monthly.totalPlannedCount > 0
                  ? `${monthly.completedPlannedCount}/${monthly.totalPlannedCount}`
                  : pick('无排课', 'None')}
              </div>
            </div>
          </section>

          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-white rounded-[20px] p-6 space-y-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#18181B]">
                  {pick('周期能力对比', 'Capability Change')}
                </h2>
                <span className="text-[11px] text-[#A1A1AA]">
                  {isEn ? monthly.comparison.baselineLabelEn : monthly.comparison.baselineLabelZh}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4 num-tabular">
                <div className="rounded-[14px] bg-[#FAF9F6] p-4">
                  <div className="text-[11px] text-[#71717A]">{pick('估算有效瓦数 eFTP', 'Est. FTP (eFTP)')}</div>
                  <div className="mt-1.5 text-2xl font-bold text-[#18181B]">
                    {monthly.comparison.recentEFtp ? `${monthly.comparison.recentEFtp}W` : '—'}
                  </div>
                  {monthly.comparison.eFtpDeltaWatts !== null && (
                    <div
                      className={`text-xs font-medium mt-1 ${
                        monthly.comparison.eFtpDeltaWatts >= 0 ? 'text-[#15803D]' : 'text-[#B42318]'
                      }`}
                    >
                      {monthly.comparison.eFtpDeltaWatts >= 0 ? '+' : ''}
                      {monthly.comparison.eFtpDeltaWatts}W
                    </div>
                  )}
                </div>

                <div className="rounded-[14px] bg-[#FAF9F6] p-4">
                  <div className="text-[11px] text-[#71717A]">{pick('有氧效率 EF', 'Aerobic EF')}</div>
                  <div className="mt-1.5 text-2xl font-bold text-[#18181B]">
                    {monthly.comparison.recentEf ? monthly.comparison.recentEf.toFixed(2) : '—'}
                  </div>
                  {monthly.comparison.efDeltaPct !== null && (
                    <div
                      className={`text-xs font-medium mt-1 ${
                        monthly.comparison.efDeltaPct >= 0 ? 'text-[#15803D]' : 'text-[#B42318]'
                      }`}
                    >
                      {monthly.comparison.efDeltaPct >= 0 ? '+' : ''}
                      {monthly.comparison.efDeltaPct}%
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-1">
                {monthly.comparison.improvedDims.length > 0 && (
                  <div className="rounded-[12px] bg-[#F7F7F5] px-3.5 py-2.5">
                    <div className="text-[11px] text-[#71717A]">{pick('优势维度', 'Strongest Axes')}</div>
                    <div className="mt-1 font-semibold text-[#18181B]">
                      {monthly.comparison.improvedDims
                        .map((d) => `${isEn ? d.labelEn : d.labelZh} P${d.percentile}`)
                        .join(' · ')}
                    </div>
                  </div>
                )}
                {monthly.comparison.weakestDimLabelZh && (
                  <div className="rounded-[12px] bg-[#FFF7F4] px-3.5 py-2.5">
                    <div className="text-[11px] text-[#D94E1F]">{pick('优先突破短板', 'Top Limiter')}</div>
                    <div className="mt-1 font-semibold text-[#18181B]">
                      {isEn ? monthly.comparison.weakestDimLabelEn : monthly.comparison.weakestDimLabelZh}
                      {monthly.comparison.weakestDimPercentile !== null
                        ? ` · P${monthly.comparison.weakestDimPercentile}`
                        : ''}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 bg-white rounded-[20px] p-6 flex flex-col justify-between gap-5">
              <p className="text-[13.5px] leading-[1.7] text-[#27272A]">
                {isEn ? monthly.summaryEn : monthly.summaryZh}
              </p>
              {onStart4WkBlock && (
                <button
                  type="button"
                  onClick={() => onStart4WkBlock(monthly.comparison.weakestDimKey || undefined)}
                  className="btn-primary h-10 px-4 rounded-[12px] text-xs font-semibold w-full"
                >
                  {pick('前往 4 周提瓦 / 备赛 →', 'Open 4-Wk Build / Plan →')}
                </button>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
