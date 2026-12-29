import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { WorkoutBarChart } from './WorkoutBarChart';
import { ConfirmDialog } from './ConfirmDialog';
import type {
  AthleteProfile,
  PlanChatMessage,
  PlanDayItem,
  RacePlanInput,
  RaceType,
  TrainingAudit30d,
  TrainingPlan,
  Workout,
} from '../types';
import { formatDuration } from '../types';

interface RacePlanViewProps {
  profile: AthleteProfile;
  activePlan: TrainingPlan | null;
  icuConnected: boolean;
  embedded?: boolean;
  onPlanUpdated: (plan: TrainingPlan) => void;
  onGoCalendar?: (appliedToastText?: string) => void;
  onEditWorkoutInCustomForm: (workout: Workout) => void;
  onSelectWorkout?: (workout: Workout, defaultDate?: string) => void;
  onOpenPro: (trigger?: string) => void;
  onGoConnect: () => void;
}

const RACE_PRESETS: Array<{
  type: RaceType;
  label: string;
  name: string;
  distanceKm: number;
  elevationM: number;
}> = [
  { type: 'climb', label: '爬坡赛 / 刷 PR', name: '经典长爬坡赛', distanceKm: 35, elevationM: 1150 },
  { type: 'gran_fondo', label: '格兰芬多', name: '格兰芬多大众耐力赛', distanceKm: 120, elevationM: 1650 },
  { type: 'lake_endurance', label: '环湖耐力赛', name: '环湖长距离耐力挑战', distanceKm: 138, elevationM: 980 },
  { type: 'criterium', label: '城市绕圈赛', name: '城市绕圈拉扯赛', distanceKm: 48, elevationM: 220 },
];

const WEEKDAY_LABELS = [
  [1, '周一'],
  [2, '周二'],
  [3, '周三'],
  [4, '周四'],
  [5, '周五'],
  [6, '周六'],
  [7, '周日'],
] as const;

const CHAT_STARTERS: Array<{ label: string; prompt: string }> = [
  {
    label: '复盘近 30 天强弱项',
    prompt: '先帮我深度分析最近 30 天的训练负荷、强弱项与疲劳状态，再建议下一阶段怎么练',
  },
  {
    label: '120km 格兰芬多备赛',
    prompt: '2个月后有场 120km 格兰芬多（爬升 1600m），工作日最多 1 小时骑行台，周六固定跟车队团练',
  },
  {
    label: '8 周爬坡阈值提升',
    prompt: '想用 8 周把爬坡阈值练上去，每周二、四、六、日能骑，最近有点累首周别太猛',
  },
];

function defaultFutureDate(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function RacePlanView({
  profile,
  activePlan,
  icuConnected,
  embedded = false,
  onPlanUpdated,
  onGoCalendar,
  onEditWorkoutInCustomForm,
  onSelectWorkout,
  onOpenPro,
  onGoConnect,
}: RacePlanViewProps) {
  const [raceType, setRaceType] = useState<RaceType>(activePlan?.input.raceType || 'climb');
  const [raceName, setRaceName] = useState(activePlan?.input.raceName || '经典长爬坡赛');
  const [raceDate, setRaceDate] = useState(activePlan?.input.raceDate || defaultFutureDate(56));
  const [distanceKm, setDistanceKm] = useState(activePlan?.input.distanceKm || 35);
  const [elevationM, setElevationM] = useState(activePlan?.input.elevationM || 1150);
  const [weeklyHours, setWeeklyHours] = useState(activePlan?.input.weeklyHours || 9.5);
  const [availableDays, setAvailableDays] = useState<number[]>(activePlan?.input.availableDays || [2, 4, 6, 7]);
  const [strengthDays, setStrengthDays] = useState<number[]>(activePlan?.input.strengthDays || [3]);
  const [weekendHardRide, setWeekendHardRide] = useState(activePlan?.input.weekendHardRide ?? true);
  const [coachNotes, setCoachNotes] = useState(activePlan?.input.coachNotes || '');

  // Last 30 days physiological training audit (read BEFORE coaching)
  const [audit30d, setAudit30d] = useState<TrainingAudit30d | null>(null);
  const [auditLoading, setAuditLoading] = useState(true);

  const buildWelcomeMsg = (audit?: TrainingAudit30d | null): PlanChatMessage => {
    if (audit && audit.totalRides > 0) {
      const cpStr = audit.cpPeaks
        .filter((c) => c.key === '300' || c.key === '1200')
        .map((c) => `${c.label} ${c.watts}W`)
        .join(' / ');
      return {
        role: 'assistant',
        content: `已读取近 30 天训练：${audit.coachOpeningInsight}${cpStr ? `（峰值 ${cpStr}）` : ''}\n直接输入赛事目标与时间安排，我会自动同步生成参数。`,
      };
    }
    return {
      role: 'assistant',
      content: `当前基准 FTP ${profile.ftp}W / ${profile.weightKg}kg。告诉我目标赛事、每周可骑天数与身体限制，我自动配置计划参数。`,
    };
  };

  const [chatMessages, setChatMessages] = useState<PlanChatMessage[]>(() => [buildWelcomeMsg(null)]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [syncedFromChat, setSyncedFromChat] = useState(false);
  const [mobileStudioTab, setMobileStudioTab] = useState<'params' | 'chat'>('params');
  const chatScrollRef = useRef<HTMLDivElement>(null);

  const [generating, setGenerating] = useState(false);
  const [selectedWeek, setSelectedWeek] = useState(1);
  const [pendingPushDay, setPendingPushDay] = useState<{ day: PlanDayItem; kind: 'workout' | 'note' } | null>(null);
  const [pushing, setPushing] = useState(false);
  const [showApplyDialog, setShowApplyDialog] = useState(false);
  const [pushWeek1ToIcu, setPushWeek1ToIcu] = useState(false);
  const [applyingPlan, setApplyingPlan] = useState(false);
  const [unapplyingPlan, setUnapplyingPlan] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const planPreviewRef = useRef<HTMLDivElement>(null);

  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  useEffect(() => {
    let active = true;
    setAuditLoading(true);
    apiClient
      .getTrainingAudit30d()
      .then((res) => {
        if (!active) return;
        setAudit30d(res.audit);
        setChatMessages((prev) =>
          prev.length === 1 && prev[0].role === 'assistant' ? [buildWelcomeMsg(res.audit)] : prev
        );
        if (!activePlan && res.audit.avgWeeklyHours >= 3) {
          const suggested = Math.min(20, Math.max(4, Math.round(res.audit.avgWeeklyHours * 2) / 2));
          setWeeklyHours(suggested);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setAuditLoading(false);
      });
    return () => {
      active = false;
    };
  }, [profile.ftp, profile.weightKg]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessages, chatBusy]);

  const applyPreset = (p: (typeof RACE_PRESETS)[number]) => {
    setRaceType(p.type);
    setRaceName(p.name);
    setDistanceKm(p.distanceKm);
    setElevationM(p.elevationM);
  };

  const toggleDay = (list: number[], setter: (v: number[]) => void, day: number) => {
    setter(list.includes(day) ? list.filter((d) => d !== day) : [...list, day].sort((a, b) => a - b));
  };

  const handleSendChat = async (presetText?: string) => {
    const text = (presetText ?? chatInput).trim();
    if (!text || chatBusy) return;
    const nextHistory: PlanChatMessage[] = [...chatMessages, { role: 'user', content: text }];
    analytics.track('plan_chat_send', {
      isStarter: Boolean(presetText),
      msgCount: nextHistory.length,
      charLen: text.length,
    });
    setChatMessages(nextHistory);
    if (!presetText) setChatInput('');
    setChatBusy(true);
    setToast(null);
    try {
      const res = await apiClient.chatForPlan({
        messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        currentInput: {
          raceName,
          raceDate,
          raceType,
          distanceKm,
          elevationM,
          weeklyHours,
          availableDays,
          strengthDays,
          weekendHardRide,
          coachNotes,
        },
      });

      if (res.audit) setAudit30d(res.audit);
      const p = res.extractedPatch || {};
      let patched = false;
      if (p.raceName) { setRaceName(p.raceName); patched = true; }
      if (p.raceDate) { setRaceDate(p.raceDate); patched = true; }
      if (p.raceType) { setRaceType(p.raceType); patched = true; }
      if (typeof p.distanceKm === 'number') { setDistanceKm(p.distanceKm); patched = true; }
      if (typeof p.elevationM === 'number') { setElevationM(p.elevationM); patched = true; }
      if (typeof p.weeklyHours === 'number') { setWeeklyHours(p.weeklyHours); patched = true; }
      if (Array.isArray(p.availableDays) && p.availableDays.length >= 2) { setAvailableDays(p.availableDays); patched = true; }
      if (Array.isArray(p.strengthDays)) { setStrengthDays(p.strengthDays); patched = true; }
      if (typeof p.weekendHardRide === 'boolean') { setWeekendHardRide(p.weekendHardRide); patched = true; }
      if (p.coachNotes) { setCoachNotes(p.coachNotes); patched = true; }
      if (patched) setSyncedFromChat(true);

      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          patchSummary: res.patchSummary,
          readyToGenerate: res.readyToGenerate,
        },
      ]);
    } catch (e: any) {
      setChatMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `抱歉，刚才连接教练服务出了点波动（${e.message}），请再发一次或直接微调右侧参数生成。` },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  const handleGenerate = async () => {
    setGenerating(true);
    setToast(null);
    try {
      const input: RacePlanInput = {
        raceName,
        raceDate,
        raceType,
        distanceKm: Number(distanceKm) || 50,
        elevationM: Number(elevationM) || 500,
        weeklyHours: Number(weeklyHours) || 8,
        availableDays: availableDays.length >= 2 ? availableDays : [2, 4, 6, 7],
        strengthDays,
        weekendHardRide,
        weightKg: profile.weightKg,
        ftp: profile.ftp,
        coachNotes: coachNotes.trim() || undefined,
      };
      const res = await apiClient.generatePlan(input, true);
      analytics.track('plan_generate', {
        raceType: input.raceType,
        distanceKm: input.distanceKm,
        elevationM: input.elevationM,
        weeklyHours: input.weeklyHours,
        dayCount: input.availableDays.length,
        weekendHardRide: input.weekendHardRide,
        totalWeeks: res.plan.totalWeeks,
        ok: true,
      });
      onPlanUpdated(res.plan);
      setSelectedWeek(1);
      setToast({
        type: 'ok',
        text: `已生成 ${res.plan.totalWeeks} 周备赛方案预览 · 请在下方审阅课表后点击「应用到训练日历」`,
      });
      window.setTimeout(() => {
        planPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 90);
    } catch (e: any) {
      analytics.track('plan_generate', {
        raceType,
        ok: false,
      });
      setToast({ type: 'err', text: e.message });
    } finally {
      setGenerating(false);
    }
  };

  const handleApplyReplacement = async () => {
    try {
      const res = await apiClient.applyPlanReplacement();
      analytics.track('plan_apply_replacement', { ok: true });
      onPlanUpdated(res.plan);
      setToast({ type: 'ok', text: '已应用动态调课：周中质量课已替换为轻松有氧恢复（不叠加疲劳）' });
    } catch (e: any) {
      analytics.track('plan_apply_replacement', { ok: false });
      setToast({ type: 'err', text: e.message });
    }
  };

  const handleConfirmApplyToCalendar = async () => {
    setApplyingPlan(true);
    setToast(null);
    try {
      const res = await apiClient.applyPlanToCalendar(Boolean(icuConnected && pushWeek1ToIcu));
      analytics.track('plan_apply_calendar', {
        totalWeeks: res.plan.totalWeeks,
        pushWeek1ToIcu: Boolean(icuConnected && pushWeek1ToIcu),
        icuPushedCount: res.icuPushedCount || 0,
      });
      onPlanUpdated(res.plan);
      setShowApplyDialog(false);
      const icuSuffix =
        res.icuPushedCount && res.icuPushedCount > 0
          ? `（并已同步第 1 周 ${res.icuPushedCount} 节课表至 Intervals.icu）`
          : res.icuPushWarning
            ? `（ICU 同步提示：${res.icuPushWarning}）`
            : '';
      const msg = `已将「${res.plan.input.raceName}」应用到训练日历${icuSuffix}`;
      if (onGoCalendar) {
        onGoCalendar(msg);
      } else {
        setToast({ type: 'ok', text: msg });
      }
    } catch (e: any) {
      setToast({ type: 'err', text: e?.message || '应用到日历失败' });
      setShowApplyDialog(false);
    } finally {
      setApplyingPlan(false);
    }
  };

  const handleUnapplyFromCalendar = async () => {
    setUnapplyingPlan(true);
    setToast(null);
    try {
      const res = await apiClient.unapplyPlanFromCalendar();
      analytics.track('plan_unapply_calendar', { surface: 'studio' });
      onPlanUpdated(res.plan);
      setToast({
        type: 'ok',
        text: '已从训练日历撤回该备赛方案，你可继续在此调整参数或重新应用',
      });
    } catch (e: any) {
      setToast({ type: 'err', text: e?.message || '撤回失败' });
    } finally {
      setUnapplyingPlan(false);
    }
  };

  const confirmPushToIcu = async () => {
    if (!pendingPushDay) return;
    setPushing(true);
    setToast(null);
    try {
      if (pendingPushDay.kind === 'workout' && pendingPushDay.day.workout) {
        const res = await apiClient.syncWorkoutToIcu(pendingPushDay.day.workout, pendingPushDay.day.date, true);
        analytics.track('plan_workout_sync_icu', {
          kind: 'workout',
          date: pendingPushDay.day.date,
          ok: true,
        });
        setToast({
          type: 'ok',
          text: `已推送原生 %FTP 课表至 ICU (${pendingPushDay.day.date}) · ${res.verification?.allStepsUsePctFtp ? '%FTP 回读通过' : '已提交'}`,
        });
      } else if (pendingPushDay.kind === 'note') {
        const res = await apiClient.syncNoteToIcu(pendingPushDay.day.nutrition, true);
        analytics.track('plan_workout_sync_icu', {
          kind: 'note',
          date: pendingPushDay.day.date,
          ok: true,
        });
        setToast({
          type: 'ok',
          text: `已写入独立营养 NOTE (${pendingPushDay.day.date}) · ${res.workoutsUnchanged ? '当日 WORKOUT 零修改' : '请核对日历'}`,
        });
      }
      setPendingPushDay(null);
    } catch (e: any) {
      analytics.track('plan_workout_sync_icu', {
        kind: pendingPushDay.kind,
        date: pendingPushDay.day.date,
        ok: false,
      });
      setToast({ type: 'err', text: e.message });
      setPendingPushDay(null);
    } finally {
      setPushing(false);
    }
  };

  const weeks = useMemo(() => {
    if (!activePlan) return [];
    const map = new Map<number, PlanDayItem[]>();
    for (const d of activePlan.days) {
      if (!map.has(d.weekIndex)) map.set(d.weekIndex, []);
      map.get(d.weekIndex)!.push(d);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [activePlan]);

  const currentWeekDays = weeks.find(([w]) => w === selectedWeek)?.[1] || [];
  const weekLocked = !isPro && selectedWeek > 1;
  const planWorkoutDaysCount = useMemo(
    () => (activePlan ? activePlan.days.filter((d) => d.workout && d.dayType !== 'rest').length : 0),
    [activePlan]
  );
  const planFirstDate = activePlan?.days[0]?.date || '';
  const isPlanApplied = Boolean(activePlan?.appliedToCalendar);

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Standalone Header (omitted when embedded inside CalendarHubView to avoid duplicate <h1>) */}
      {!embedded && (
        <section className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="font-editorial text-xl sm:text-2xl font-bold text-[#18181B]">AI 周期化备赛</h1>
          {!isPro && (
            <button
              type="button"
              onClick={() => onOpenPro('plan_header')}
              className="btn-surface px-3 py-1.5 rounded-lg text-xs font-medium"
            >
              第 1 周免费 · <span className="text-[#D94E1F]">Pro 全周期</span>
            </button>
          )}
        </section>
      )}

      {/* Shared 30-Day Baseline Telemetry Bar */}
      <section className="p-4 sm:px-5 rounded-[20px] bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
        {auditLoading && !audit30d ? (
          <span className="text-[11px] text-[#8C9099]">正在读取近 30 天骑行负荷…</span>
        ) : audit30d && audit30d.totalRides > 0 ? (
          <>
            <div className="flex items-center gap-2.5 flex-wrap text-[11px] text-[#5E626B] num-tabular">
              <span className="text-xs font-medium text-[#D94E1F]">
                {audit30d.statusTag}
              </span>
              <span>
                近30天 <strong className="text-[#18181B]">{audit30d.totalRides}</strong> 场
              </span>
              <span>
                周均 <strong className="text-[#18181B]">{audit30d.avgWeeklyHours}h</strong>
              </span>
              <span>
                <strong className="text-[#18181B]">{audit30d.totalTss}</strong> TSS
              </span>
              <span>
                质量 <strong className="text-[#18181B]">{audit30d.qualityCount}</strong> 次
              </span>
              <span>
                最长 <strong className="text-[#18181B]">{Math.round(audit30d.longestRideMin)}m</strong>
              </span>
            </div>

            <div className="grid grid-cols-4 gap-2.5 sm:w-56 shrink-0">
              {audit30d.weeklyBuckets.map((wk, wi) => {
                const maxH = Math.max(1, ...audit30d.weeklyBuckets.map((b) => b.hours));
                const pct = Math.round((wk.hours / maxH) * 100);
                return (
                  <div key={wk.label} className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-[#A1A1AA] num-tabular">
                      <span>{wk.label}</span>
                      <span className="text-[#18181B] font-medium">{wk.hours}h</span>
                    </div>
                    <div className="h-1 rounded-full bg-[#EFEFED] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${wi === 3 ? 'bg-[#D94E1F]' : 'bg-[#646B78]'}`}
                        style={{ width: `${Math.max(wk.hours > 0 ? 10 : 0, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="flex items-center justify-between gap-2 w-full text-[11px] text-[#8C9099]">
            <span>近 30 天暂无同步骑行，按 FTP {profile.ftp}W 基准编排</span>
            <button type="button" onClick={onGoConnect} className="text-[#D94E1F] font-medium shrink-0">
              去同步骑行 →
            </button>
          </div>
        )}
      </section>

      {/* Mobile Segmented Switcher: Params Direct Generate vs AI Chat Intake */}
      <div className="segmented-track grid grid-cols-2 p-1 rounded-xl gap-1 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileStudioTab('params')}
          className={`py-2 rounded-lg text-xs transition-all flex items-center justify-center gap-1.5 ${
            mobileStudioTab === 'params'
              ? 'segmented-btn-active'
              : 'text-[#5E626B] hover:text-[#111214]'
          }`}
        >
          <span>参数生成</span>
          {syncedFromChat && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileStudioTab('chat')}
          className={`py-2 rounded-lg text-xs transition-all ${
            mobileStudioTab === 'chat'
              ? 'segmented-btn-active'
              : 'text-[#5E626B] hover:text-[#111214]'
          }`}
        >
          AI 对话定制
        </button>
      </div>

      {/* 2-Column Conversational Planning Studio — borderless gallery sheets */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: AI Coach Intake Chat Window */}
        <div
          className={`lg:col-span-7 bg-white rounded-[20px] p-6 sm:p-7 flex-col justify-between gap-4 ${
            mobileStudioTab === 'chat' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F2F2EE]">
            <h2 className="text-sm font-semibold text-[#18181B]">AI 备赛顾问</h2>
            {chatMessages.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  setChatMessages([buildWelcomeMsg(audit30d)]);
                  setSyncedFromChat(false);
                }}
                className="text-xs text-[#A1A1AA] hover:text-[#18181B] shrink-0"
              >
                重置对话
              </button>
            )}
          </div>

          {/* Scrollable Messages */}
          <div
            ref={chatScrollRef}
            className="flex-1 min-h-[200px] max-h-[360px] overflow-y-auto space-y-3 pr-1"
          >
            {chatMessages.map((m, idx) => {
              const isUser = m.role === 'user';
              const isLatestAssistant = !isUser && idx === chatMessages.length - 1;
              return (
                <div key={idx} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-1.5`}>
                  <div
                    className={`max-w-[90%] rounded-2xl px-4 py-3 text-[13px] leading-relaxed whitespace-pre-line ${
                      isUser
                        ? 'bg-[#EAEAE4] text-[#18181B] rounded-br-sm'
                        : 'bg-[#F7F7F5] text-[#3F3F46] rounded-bl-sm'
                    }`}
                  >
                    {m.content}
                  </div>

                  {!isUser && m.patchSummary && m.patchSummary.length > 0 && (
                    <div className="flex items-center gap-2 flex-wrap pl-1 text-[11px] text-[#71717A]">
                      <span>已同步：{m.patchSummary.join(' · ')}</span>
                    </div>
                  )}

                  {isLatestAssistant && m.readyToGenerate && (
                    <div className="pl-1 pt-0.5">
                      <button
                        type="button"
                        disabled={generating}
                        onClick={handleGenerate}
                        className="btn-primary px-4 py-1.5 rounded-[9px] text-xs font-medium disabled:opacity-50"
                      >
                        {generating ? '正在编排周期计划…' : '按以上参数生成计划 →'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {chatBusy && (
              <div className="flex items-start">
                <div className="px-4 py-2.5 rounded-2xl rounded-bl-sm bg-[#F7F7F5] text-xs text-[#A1A1AA] flex items-center gap-2">
                  <span className="inline-block w-3.5 h-3.5 border-2 border-[#E5E5E0] border-t-[#18181B] rounded-full animate-spin" />
                  <span>正在整理备赛方案…</span>
                </div>
              </div>
            )}
          </div>

          {/* Concise Topic Chips */}
          {chatMessages.length === 1 && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
              {CHAT_STARTERS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  disabled={chatBusy}
                  onClick={() => handleSendChat(s.prompt)}
                  className="chip-selectable px-3 py-1.5 rounded-lg text-xs shrink-0"
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          {/* Chat Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendChat();
            }}
            className="flex gap-2 pt-3 border-t border-[#F2F2EE]"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="输入赛事、每周可用时间、团练或出差安排…"
              className="field flex-1 min-w-0 h-9 px-3.5 rounded-[10px] text-xs"
            />
            <button
              type="submit"
              disabled={chatBusy || !chatInput.trim()}
              className="btn-surface h-9 px-4 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-40"
            >
              发送
            </button>
          </form>
        </div>

        {/* Right: Live Synced Plan Parameter Sheet */}
        <div
          className={`lg:col-span-5 bg-white rounded-[20px] p-6 sm:p-7 flex-col justify-between gap-5 ${
            mobileStudioTab === 'params' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F2F2EE]">
              <h2 className="text-sm font-semibold text-[#18181B]">计划参数确认</h2>
              {syncedFromChat && (
                <span className="text-[11px] text-[#D94E1F] font-medium">已随对话更新</span>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {RACE_PRESETS.map((p) => (
                <button
                  key={p.type}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className={`px-3 py-1 rounded-lg text-xs ${
                    raceType === p.type ? 'chip-selected' : 'chip-selectable'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="col-span-2">
                <label className="block text-[11px] text-[#A1A1AA] mb-1">目标赛事 / 路线</label>
                <input
                  type="text"
                  value={raceName}
                  onChange={(e) => setRaceName(e.target.value)}
                  className="field w-full h-9 px-3 rounded-[10px]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#A1A1AA] mb-1">目标日期</label>
                <input
                  type="date"
                  value={raceDate}
                  onChange={(e) => setRaceDate(e.target.value)}
                  className="field w-full h-9 px-3 rounded-[10px] num-tabular"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#A1A1AA] mb-1">每周训练时长 (h)</label>
                <input
                  type="number"
                  min={3}
                  max={25}
                  step={0.5}
                  value={weeklyHours}
                  onChange={(e) => setWeeklyHours(Number(e.target.value))}
                  className="field w-full h-9 px-3 rounded-[10px] num-tabular"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#A1A1AA] mb-1">距离 (km)</label>
                <input
                  type="number"
                  value={distanceKm}
                  onChange={(e) => setDistanceKm(Number(e.target.value))}
                  className="field w-full h-9 px-3 rounded-[10px] num-tabular"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#A1A1AA] mb-1">爬升 (m)</label>
                <input
                  type="number"
                  value={elevationM}
                  onChange={(e) => setElevationM(Number(e.target.value))}
                  className="field w-full h-9 px-3 rounded-[10px] num-tabular"
                />
              </div>
            </div>

            <div className="space-y-3 text-xs pt-3 border-t border-[#F2F2EE]">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-[#A1A1AA] w-11 shrink-0">骑行日</span>
                {WEEKDAY_LABELS.map(([num, label]) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => toggleDay(availableDays, setAvailableDays, num)}
                    className={`px-2 py-1 rounded-md text-[11px] ${
                      availableDays.includes(num) ? 'chip-selected' : 'chip-selectable'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-[#A1A1AA] w-11 shrink-0">力量日</span>
                {WEEKDAY_LABELS.map(([num, label]) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => toggleDay(strengthDays, setStrengthDays, num)}
                    className={`px-2 py-1 rounded-md text-[11px] ${
                      strengthDays.includes(num) ? 'chip-selected' : 'chip-selectable'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 text-[11px] text-[#71717A] cursor-pointer">
                <input
                  type="checkbox"
                  checked={weekendHardRide}
                  onChange={(e) => setWeekendHardRide(e.target.checked)}
                  className="w-3.5 h-3.5 rounded accent-[#D94E1F]"
                />
                周末高强度团练自动替换周中质量课（不叠加）
              </label>

              <div>
                <label className="block text-[11px] text-[#A1A1AA] mb-1">补充需求 / 限制备忘</label>
                <textarea
                  rows={2}
                  value={coachNotes}
                  onChange={(e) => setCoachNotes(e.target.value)}
                  placeholder="左侧聊天后会自动整理到这里，也可手动补充…"
                  className="field w-full px-3 py-2 rounded-[10px] text-xs resize-none"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2.5 pt-3 border-t border-[#F2F2EE]">
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerate}
              className="btn-primary w-full h-10 rounded-[10px] font-medium text-xs disabled:opacity-50"
            >
              {generating ? '正在编排周期计划…' : '生成 AI 备赛计划'}
            </button>

            {toast && (
              <div
                className={`px-3.5 py-2.5 rounded-xl text-xs ${
                  toast.type === 'ok'
                    ? 'bg-[#F7F7F5] text-[#18181B]'
                    : 'bg-[#FEF2F0] text-[#B42318]'
                }`}
              >
                {toast.text}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Active Plan Display */}
      {activePlan && (
        <div ref={planPreviewRef} className="space-y-6 scroll-mt-16">
          {activePlan.dynamicAdjustmentAlert && (
            <div className="px-5 py-3.5 rounded-[14px] bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[13px]">
              <div className="flex items-start sm:items-center gap-2.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 sm:mt-0 shrink-0" />
                <span className="text-[#52525B] leading-relaxed">
                  <strong className="text-[#18181B]">动态调课建议：</strong>
                  {activePlan.dynamicAdjustmentAlert.suggestedAction}
                </span>
              </div>
              <button
                type="button"
                onClick={handleApplyReplacement}
                className="btn-surface h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0"
              >
                应用替换
              </button>
            </div>
          )}

          {/* Clean 4-Phase Horizontal Timeline + Explicit Apply-to-Calendar Control */}
          <div className="bg-white rounded-[20px] p-6 sm:p-7 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#F2F2EE]">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 className="font-editorial text-xl font-bold text-[#18181B]">
                    {activePlan.input.raceName} · {activePlan.input.distanceKm} km / ↗{activePlan.input.elevationM} m
                  </h2>
                  {isPlanApplied ? (
                    <span className="px-2 py-0.5 rounded-md bg-[#ECFDF3] text-[#15803D] text-[11px] font-medium">
                      ✓ 已应用到训练日历
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md bg-[#FFF4F0] text-[#D94E1F] text-[11px] font-medium">
                      待应用预览 · 尚未写入日历
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#A1A1AA] num-tabular">
                  共 {activePlan.totalWeeks} 周（{planWorkoutDaysCount} 节结构化骑行课）· 比赛日 {activePlan.input.raceDate}
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
                {isPlanApplied ? (
                  <>
                    {onGoCalendar && (
                      <button
                        type="button"
                        onClick={() => onGoCalendar()}
                        className="btn-surface h-9 px-3.5 rounded-[10px] text-xs font-medium"
                      >
                        查看训练日历 →
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={unapplyingPlan}
                      onClick={handleUnapplyFromCalendar}
                      className="h-9 px-3 rounded-[10px] text-xs text-[#71717A] hover:text-[#B42318] hover:bg-[#FEF2F0] disabled:opacity-50 transition-colors"
                    >
                      {unapplyingPlan ? '撤回中…' : '从日历撤回'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowApplyDialog(true)}
                    className="btn-primary h-9 px-4 rounded-[10px] text-xs font-semibold"
                  >
                    应用到训练日历
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-1">
              {activePlan.phases.map((p, idx) => (
                <div key={p.phase} className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        idx === 0 ? 'bg-[#D94E1F]' : 'bg-[#DCDCD6]'
                      }`}
                    />
                    <div className="h-[1px] flex-1 bg-[#EFEFED]" />
                  </div>
                  <div className="text-xs font-semibold text-[#18181B]">
                    0{idx + 1} {p.label} <span className="text-[#A1A1AA] font-normal num-tabular">({p.weeks}周)</span>
                  </div>
                  <p className="text-[11px] text-[#71717A] leading-snug">{p.focus}</p>
                </div>
              ))}
            </div>

            {activePlan.aiCoachBrief && (
              <div className="pt-4 border-t border-[#F2F2EE] space-y-1.5">
                <h3 className="text-xs font-semibold text-[#18181B]">教练备赛策略</h3>
                <p className="text-[13px] text-[#71717A] leading-relaxed whitespace-pre-line">
                  {activePlan.aiCoachBrief}
                </p>
              </div>
            )}
          </div>

          {/* Week Tabs */}
          <div className="flex items-center gap-2 overflow-x-auto py-1">
            {weeks.map(([weekNum, wDays]) => {
              const phase = wDays[0]?.phase;
              const locked = !isPro && weekNum > 1;
              return (
                <button
                  key={weekNum}
                  type="button"
                  onClick={() => setSelectedWeek(weekNum)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs shrink-0 num-tabular ${
                    selectedWeek === weekNum ? 'chip-selected' : 'chip-selectable'
                  }`}
                >
                  第 {weekNum} 周 · {phase} {locked ? '· Pro' : ''}
                </button>
              );
            })}
          </div>

          {/* Daily Cards with Authentic Colorful Z1-Z7 WorkoutBarChart */}
          {weekLocked ? (
            <div className="bg-white rounded-[20px] p-10 text-center space-y-3">
              <h3 className="text-base font-semibold text-[#18181B]">
                升级 Pro 解锁第 {selectedWeek}–{activePlan.totalWeeks} 周完整计划
              </h3>
              <p className="text-xs text-[#71717A] max-w-md mx-auto leading-relaxed">
                免费开放第 1 周完整结构化课表与营养计算；升级 Pro 解锁全周期、动态调课与一键同步。
              </p>
              <button
                type="button"
                onClick={() => onOpenPro('plan_week_lock')}
                className="btn-primary px-5 py-2.5 rounded-[10px] font-medium text-xs"
              >
                解锁全周期备赛计划
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {currentWeekDays.map((day) => (
                <div
                  key={day.date}
                  className="bg-white rounded-[20px] p-6 flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
                      <span className="num-tabular">
                        {day.date} · {WEEKDAY_LABELS[day.weekday - 1]?.[1]}
                      </span>
                      <div className="flex items-center gap-2.5 num-tabular">
                        {day.workout && (
                          <span className="text-[#71717A]">
                            {formatDuration(day.workout.duration_seconds)} · NP {Math.round(day.workout.normalized_power_pct * 100)}%
                          </span>
                        )}
                        <span className={day.dayType === 'quality' || day.dayType === 'long' ? 'text-[#D94E1F] font-medium' : ''}>
                          {day.dayType === 'quality'
                            ? '质量课'
                            : day.dayType === 'long'
                              ? '≥3h 长骑'
                              : day.dayType === 'easy'
                                ? '有氧/恢复'
                                : '休息/力量'}
                        </span>
                      </div>
                    </div>

                    <h4 className="text-sm font-semibold text-[#18181B] tracking-tight">{day.title}</h4>
                    <p className="text-xs text-[#71717A] leading-relaxed">{day.purpose}</p>

                    {day.workout && (
                      <button
                        type="button"
                        onClick={() => onSelectWorkout?.(day.workout!, day.date)}
                        className="block w-full pt-1 text-left"
                      >
                        <WorkoutBarChart workout={day.workout} compact height={64} ftp={profile.ftp} />
                      </button>
                    )}

                    <div className="pt-3 border-t border-[#F2F2EE] text-[11px] space-y-1 text-[#A1A1AA]">
                      <div className="font-medium text-[#52525B] num-tabular">{day.nutrition.icuNoteTitle}</div>
                      <div className="num-tabular">
                        碳水 {day.nutrition.carbLowG}–{day.nutrition.carbHighG}g · 蛋白 {day.nutrition.proteinLowG}–{day.nutrition.proteinHighG}g · 脂肪 {day.nutrition.fatLowG}–{day.nutrition.fatHighG}g
                      </div>
                    </div>
                  </div>

                  {/* Clean Action Footer */}
                  <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#F2F2EE] flex-wrap text-xs">
                    {day.workout && (
                      <>
                        <button
                          type="button"
                          onClick={() => onEditWorkoutInCustomForm(day.workout!)}
                          className="text-[#71717A] hover:text-[#18181B] transition-colors"
                        >
                          微调
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectWorkout?.(day.workout!, day.date)}
                          className="btn-surface h-8 px-3.5 rounded-[9px] font-medium"
                        >
                          查看 / 导出
                        </button>
                      </>
                    )}
                    {icuConnected && (
                      <button
                        type="button"
                        onClick={() => setPendingPushDay({ day, kind: 'note' })}
                        className="text-[#71717A] hover:text-[#18181B]"
                      >
                        同步营养 NOTE
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={showApplyDialog && activePlan !== null}
        title="应用备赛计划到训练日历"
        confirmLabel="确认应用到日历"
        busy={applyingPlan}
        onCancel={() => setShowApplyDialog(false)}
        onConfirm={handleConfirmApplyToCalendar}
      >
        {activePlan && (
          <div className="space-y-3 text-xs">
            <div className="p-3.5 rounded-xl bg-[#F7F7F5] space-y-1 text-[#18181B]">
              <div className="font-semibold">
                {activePlan.input.raceName} · 共 {activePlan.totalWeeks} 周（{planWorkoutDaysCount} 节骑行课表）
              </div>
              <div className="text-[#71717A] num-tabular">
                排期范围：{planFirstDate} 至 {activePlan.input.raceDate}
                {!isPro && activePlan.totalWeeks > 1 ? ' · 免费开放第 1 周，Pro 解锁全周期' : ''}
              </div>
            </div>
            <p className="text-[#71717A] leading-relaxed">
              确认后会将本方案排入你的「训练日历」，并联动计算每日训练碳水预算；不会删除你已手动排入或从 Intervals.icu 导入的课表，后续也可随时一键从日历撤回。
            </p>
            {icuConnected && (
              <label className="flex items-start gap-2 pt-1 text-[#18181B] cursor-pointer">
                <input
                  type="checkbox"
                  checked={pushWeek1ToIcu}
                  onChange={(e) => setPushWeek1ToIcu(e.target.checked)}
                  className="mt-0.5 w-3.5 h-3.5 rounded accent-[#D94E1F]"
                />
                <span>同时将第 1 周结构化课表（原生 %FTP）同步至 Intervals.icu 日历</span>
              </label>
            )}
          </div>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={pendingPushDay !== null}
        title={pendingPushDay?.kind === 'note' ? '确认写入独立营养 NOTE' : '确认写入原生 %FTP 课表至 ICU'}
        confirmLabel="确认写入"
        busy={pushing}
        onCancel={() => setPendingPushDay(null)}
        onConfirm={confirmPushToIcu}
      >
        {pendingPushDay?.kind === 'workout' ? (
          <div className="space-y-2 text-xs">
            <p className="text-[#111214]">
              日期：<strong className="num-tabular">{pendingPushDay.day.date}</strong> · 课程：<strong>{pendingPushDay.day.title}</strong>
            </p>
            <p>
              使用原生 <code className="px-1 py-0.5 rounded bg-[#F1F0EB] text-[#111214]">workout_doc (%ftp)</code> 写入 Intervals.icu，自动下发至 Zwift / Garmin / COROS / Wahoo，并在写后聚焦回读校验。
            </p>
          </div>
        ) : pendingPushDay?.kind === 'note' ? (
          <div className="space-y-2 text-xs">
            <p className="font-semibold text-[#111214]">{pendingPushDay.day.nutrition.icuNoteTitle}</p>
            <pre className="p-3 rounded-xl bg-[#F7F7F5] text-[11px] text-[#71717A] whitespace-pre-wrap font-sans">
              {pendingPushDay.day.nutrition.icuNoteBody}
            </pre>
            <p>仅写入独立 NOTE，绝不触碰当日 WORKOUT。</p>
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
