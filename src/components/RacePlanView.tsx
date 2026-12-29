import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { WorkoutBarChart } from './WorkoutBarChart';
import { ConfirmDialog } from './ConfirmDialog';
import { SyncToDeviceSheet } from './SyncToDeviceSheet';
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
  onPlanUpdated: (plan: TrainingPlan) => void;
  onEditWorkoutInCustomForm: (workout: Workout) => void;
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
  onPlanUpdated,
  onEditWorkoutInCustomForm,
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
  const [syncDaySheet, setSyncDaySheet] = useState<{ day: PlanDayItem; tab: 'export' | 'cheat' } | null>(null);
  const [pushing, setPushing] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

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
        text: `已按你的需求生成 ${res.plan.totalWeeks} 周周期化备赛计划`,
      });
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

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Compact Header + Real 30-Day Baseline Strip */}
      <section className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="font-editorial text-xl sm:text-2xl font-bold text-[#111214]">AI 周期化备赛</h1>
        {!isPro && (
          <button
            type="button"
            onClick={() => onOpenPro('plan_header')}
            className="px-3 py-1.5 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] font-medium"
          >
            第 1 周免费 · <span className="text-[#D94E1F]">Pro 全周期</span>
          </button>
        )}
      </section>

      {/* Shared 30-Day Baseline Telemetry Bar */}
      <section className="p-3 sm:p-3.5 rounded-2xl bg-white border border-[#E5E4DF] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
        {auditLoading && !audit30d ? (
          <span className="text-[11px] text-[#8C9099]">正在读取近 30 天骑行负荷…</span>
        ) : audit30d && audit30d.totalRides > 0 ? (
          <>
            <div className="flex items-center gap-2.5 flex-wrap text-[11px] text-[#5E626B] num-tabular">
              <span className="px-2 py-0.5 rounded-full bg-[#FFF9F7] border border-[#F5C2B3] text-[10px] text-[#D94E1F] font-medium">
                {audit30d.statusTag}
              </span>
              <span>
                近30天 <strong className="text-[#111214]">{audit30d.totalRides}</strong> 场
              </span>
              <span>
                周均 <strong className="text-[#111214]">{audit30d.avgWeeklyHours}h</strong>
              </span>
              <span>
                <strong className="text-[#111214]">{audit30d.totalTss}</strong> TSS
              </span>
              <span>
                质量 <strong className="text-[#111214]">{audit30d.qualityCount}</strong> 次
              </span>
              <span>
                最长 <strong className="text-[#111214]">{Math.round(audit30d.longestRideMin)}m</strong>
              </span>
            </div>

            <div className="grid grid-cols-4 gap-2 sm:w-56 shrink-0">
              {audit30d.weeklyBuckets.map((wk, wi) => {
                const maxH = Math.max(1, ...audit30d.weeklyBuckets.map((b) => b.hours));
                const pct = Math.round((wk.hours / maxH) * 100);
                return (
                  <div key={wk.label} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[10px] text-[#8C9099] num-tabular">
                      <span>{wk.label}</span>
                      <span className="text-[#111214] font-medium">{wk.hours}h</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[#E9E7DF] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${wi === 3 ? 'bg-[#D94E1F]' : 'bg-[#111214]'}`}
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
      <div className="grid grid-cols-2 p-1 rounded-xl bg-white border border-[#E5E4DF] gap-1 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileStudioTab('params')}
          className={`py-2 rounded-lg text-xs transition-colors flex items-center justify-center gap-1.5 ${
            mobileStudioTab === 'params'
              ? 'bg-[#111214] text-white font-semibold'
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
          className={`py-2 rounded-lg text-xs transition-colors ${
            mobileStudioTab === 'chat'
              ? 'bg-[#111214] text-white font-semibold'
              : 'text-[#5E626B] hover:text-[#111214]'
          }`}
        >
          AI 对话定制
        </button>
      </div>

      {/* 2-Column Conversational Planning Studio */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-stretch">
        {/* Left: AI Coach Intake Chat Window */}
        <div
          className={`lg:col-span-7 bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 flex-col justify-between gap-3.5 ${
            mobileStudioTab === 'chat' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#F1F0EB]">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[#D94E1F]" />
              <h2 className="text-sm font-semibold text-[#111214]">AI 备赛顾问</h2>
            </div>
            {chatMessages.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  setChatMessages([buildWelcomeMsg(audit30d)]);
                  setSyncedFromChat(false);
                }}
                className="text-[11px] text-[#8C9099] hover:text-[#111214] shrink-0"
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
                    className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-line ${
                      isUser
                        ? 'bg-[#111214] text-white rounded-br-sm'
                        : 'bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] rounded-bl-sm'
                    }`}
                  >
                    {m.content}
                  </div>

                  {!isUser && m.patchSummary && m.patchSummary.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap pl-1">
                      <span className="text-[10px] text-[#8C9099]">已同步：</span>
                      {m.patchSummary.map((tag, ti) => (
                        <span
                          key={ti}
                          className="px-2 py-0.5 rounded-full bg-[#FFF9F7] border border-[#F5C2B3] text-[10px] text-[#D94E1F] font-medium"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {isLatestAssistant && m.readyToGenerate && (
                    <div className="pl-1 pt-0.5">
                      <button
                        type="button"
                        disabled={generating}
                        onClick={handleGenerate}
                        className="px-4 py-1.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium transition-colors disabled:opacity-50"
                      >
                        {generating ? '正在编排周期计划…' : '✓ 按以上参数生成计划 →'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {chatBusy && (
              <div className="flex items-start">
                <div className="px-3.5 py-2.5 rounded-2xl rounded-bl-sm bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#8C9099] flex items-center gap-2">
                  <span className="inline-block w-3.5 h-3.5 border-2 border-[#E5E4DF] border-t-[#111214] rounded-full animate-spin" />
                  <span>正在整理备赛方案…</span>
                </div>
              </div>
            )}
          </div>

          {/* Concise Topic Chips (before first user turn) */}
          {chatMessages.length === 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              {CHAT_STARTERS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  disabled={chatBusy}
                  onClick={() => handleSendChat(s.prompt)}
                  className="px-3 py-1.5 rounded-full bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#5E626B] hover:text-[#111214] shrink-0 transition-colors"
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
            className="flex gap-2 pt-2.5 border-t border-[#F1F0EB]"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="输入赛事、每周可用时间、团练或出差安排…"
              className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] placeholder-[#8C9099] focus:outline-none focus:bg-white focus:border-[#111214]"
            />
            <button
              type="submit"
              disabled={chatBusy || !chatInput.trim()}
              className="px-4 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium shrink-0 disabled:opacity-40"
            >
              发送
            </button>
          </form>
        </div>

        {/* Right: Live Synced Plan Parameter Card */}
        <div
          className={`lg:col-span-5 bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 flex-col justify-between gap-4 ${
            mobileStudioTab === 'params' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F1F0EB]">
              <h2 className="text-sm font-semibold text-[#111214]">计划参数确认</h2>
              {syncedFromChat && (
                <span className="px-2 py-0.5 rounded-full bg-[#FFF9F7] border border-[#F5C2B3] text-[10px] text-[#D94E1F] font-medium">
                  已随对话更新
                </span>
              )}
            </div>

            {/* Quiet Preset Chips */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {RACE_PRESETS.map((p) => (
                <button
                  key={p.type}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className={`px-2.5 py-1 rounded-full text-[11px] border transition-colors ${
                    raceType === p.type
                      ? 'bg-[#111214] border-[#111214] text-white font-medium'
                      : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Compact Parameters Grid */}
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="col-span-2">
                <label className="block text-[11px] text-[#8C9099] mb-1">目标赛事 / 路线</label>
                <input
                  type="text"
                  value={raceName}
                  onChange={(e) => setRaceName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8C9099] mb-1">目标日期</label>
                <input
                  type="date"
                  value={raceDate}
                  onChange={(e) => setRaceDate(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214] num-tabular"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8C9099] mb-1">每周训练时长 (h)</label>
                <input
                  type="number"
                  min={3}
                  max={25}
                  step={0.5}
                  value={weeklyHours}
                  onChange={(e) => setWeeklyHours(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8C9099] mb-1">距离 (km)</label>
                <input
                  type="number"
                  value={distanceKm}
                  onChange={(e) => setDistanceKm(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8C9099] mb-1">爬升 (m)</label>
                <input
                  type="number"
                  value={elevationM}
                  onChange={(e) => setElevationM(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                />
              </div>
            </div>

            {/* Availability + Strength */}
            <div className="space-y-2.5 text-xs pt-2 border-t border-[#F1F0EB]">
              <div className="flex items-center gap-1 flex-wrap">
                <span className="text-[11px] text-[#8C9099] w-11 shrink-0">骑行日</span>
                {WEEKDAY_LABELS.map(([num, label]) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => toggleDay(availableDays, setAvailableDays, num)}
                    className={`px-2 py-1 rounded-md border text-[11px] transition-colors ${
                      availableDays.includes(num)
                        ? 'bg-[#111214] border-[#111214] text-white'
                        : 'bg-white border-[#E5E4DF] text-[#8C9099]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 flex-wrap">
                <span className="text-[11px] text-[#8C9099] w-11 shrink-0">力量日</span>
                {WEEKDAY_LABELS.map(([num, label]) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => toggleDay(strengthDays, setStrengthDays, num)}
                    className={`px-2 py-1 rounded-md border text-[11px] transition-colors ${
                      strengthDays.includes(num)
                        ? 'bg-[#5E626B] border-[#5E626B] text-white'
                        : 'bg-white border-[#E5E4DF] text-[#8C9099]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 text-[11px] text-[#5E626B] cursor-pointer">
                <input
                  type="checkbox"
                  checked={weekendHardRide}
                  onChange={(e) => setWeekendHardRide(e.target.checked)}
                  className="accent-[#111214]"
                />
                周末高强度团练自动替换周中质量课（不叠加）
              </label>

              <div>
                <label className="block text-[11px] text-[#8C9099] mb-1">补充需求 / 限制备忘</label>
                <textarea
                  rows={2}
                  value={coachNotes}
                  onChange={(e) => setCoachNotes(e.target.value)}
                  placeholder="左侧聊天后会自动整理到这里，也可手动补充（如出差、膝盖保护、骑行台时长上限）"
                  className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214] resize-none"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2.5 pt-2 border-t border-[#F1F0EB]">
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerate}
              className="w-full py-2.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white font-medium text-xs transition-colors disabled:opacity-50"
            >
              {generating ? '正在编排周期 + 生成教练总评…' : '生成 AI 备赛计划'}
            </button>

            {toast && (
              <div
                className={`p-3 rounded-xl text-xs border ${
                  toast.type === 'ok'
                    ? 'bg-[#FAF9F6] border-[#D0CEC7] text-[#111214]'
                    : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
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
        <div className="space-y-5">
          {/* Dynamic Re-plan Notice */}
          {activePlan.dynamicAdjustmentAlert && (
            <div className="p-4 rounded-2xl bg-white border border-[#D94E1F]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#D94E1F]">
                  <span className="w-2 h-2 rounded-full bg-[#D94E1F]" />
                  动态调课建议（基于近期室外做功块）
                </div>
                <p className="text-xs text-[#5E626B] leading-relaxed">
                  {activePlan.dynamicAdjustmentAlert.suggestedAction}
                </p>
              </div>
              <button
                type="button"
                onClick={handleApplyReplacement}
                className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium shrink-0"
              >
                应用替换（不叠加）
              </button>
            </div>
          )}

          {/* Clean 4-Phase Horizontal Timeline */}
          <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-4">
            <div className="flex items-baseline justify-between flex-wrap gap-2">
              <h2 className="font-editorial text-xl font-bold text-[#111214]">
                {activePlan.input.raceName} · {activePlan.input.distanceKm} km / ↗{activePlan.input.elevationM} m
              </h2>
              <span className="text-xs text-[#8C9099] num-tabular">
                共 {activePlan.totalWeeks} 周 · 比赛日 {activePlan.input.raceDate}
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
              {activePlan.phases.map((p, idx) => (
                <div key={p.phase} className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        idx === 0 ? 'bg-[#D94E1F]' : 'bg-[#D0CEC7]'
                      }`}
                    />
                    <div className="h-[1px] flex-1 bg-[#E5E4DF]" />
                  </div>
                  <div className="text-xs font-semibold text-[#111214]">
                    0{idx + 1} {p.label} <span className="text-[#8C9099] font-normal num-tabular">({p.weeks}周)</span>
                  </div>
                  <p className="text-[11px] text-[#5E626B] leading-snug">{p.focus}</p>
                </div>
              ))}
            </div>
          </div>

          {/* AI Coach Brief */}
          <div className="bg-white border border-[#E5E4DF] border-l-2 border-l-[#D94E1F] rounded-2xl p-5 space-y-2">
            <h3 className="text-sm font-semibold text-[#111214]">AI 教练备赛策略</h3>
            <p className="text-xs text-[#5E626B] leading-relaxed whitespace-pre-line">
              {activePlan.aiCoachBrief}
            </p>
          </div>

          {/* Week Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {weeks.map(([weekNum, wDays]) => {
              const phase = wDays[0]?.phase;
              const locked = !isPro && weekNum > 1;
              return (
                <button
                  key={weekNum}
                  type="button"
                  onClick={() => setSelectedWeek(weekNum)}
                  className={`px-3.5 py-1.5 rounded-full text-xs border shrink-0 transition-colors num-tabular ${
                    selectedWeek === weekNum
                      ? 'bg-[#111214] border-[#111214] text-white font-medium'
                      : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0]'
                  }`}
                >
                  第 {weekNum} 周 · {phase} {locked ? '· PRO' : ''}
                </button>
              );
            })}
          </div>

          {/* Daily Cards with Colorful WorkoutBarChart */}
          {weekLocked ? (
            <div className="bg-white border border-[#E5E4DF] rounded-2xl p-10 text-center space-y-3">
              <h3 className="text-base font-bold text-[#111214]">
                升级 Pro 解锁第 {selectedWeek}–{activePlan.totalWeeks} 周完整计划
              </h3>
              <p className="text-xs text-[#5E626B] max-w-md mx-auto leading-relaxed">
                免费试算开放第 1 周完整结构化课表与营养计算；升级 Pro（单次备赛 ¥9.9 / 年卡 ¥99）解锁全周期、动态调课与一键推送码表。
              </p>
              <button
                type="button"
                onClick={() => onOpenPro('plan_week_lock')}
                className="px-5 py-2.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white font-medium text-xs"
              >
                立即解锁全周期备赛计划
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {currentWeekDays.map((day) => (
                <div
                  key={day.date}
                  className="bg-white border border-[#E5E4DF] rounded-2xl p-5 flex flex-col justify-between space-y-3.5"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-[#8C9099] num-tabular">
                        {day.date} · {WEEKDAY_LABELS[day.weekday - 1]?.[1]}
                      </span>
                      <div className="flex items-center gap-2">
                        {day.workout && day.workout.source !== 'CyclingHub AI' && day.workout.source !== 'CyclingHub AI 动态调课' && (
                          <span className="px-1.5 py-0.5 text-[10px] rounded bg-[#FAF9F6] border border-[#E5E4DF] text-[#5E626B]">
                            课表库
                          </span>
                        )}
                        {day.workout && (
                          <span className="text-xs text-[#5E626B] num-tabular">
                            {formatDuration(day.workout.duration_seconds)} · NP {Math.round(day.workout.normalized_power_pct * 100)}%
                          </span>
                        )}
                        <span
                          className={`px-2 py-0.5 text-[10px] rounded-md border ${
                            day.dayType === 'quality' || day.dayType === 'long'
                              ? 'bg-[#D94E1F]/10 text-[#D94E1F] border-[#D94E1F]/25 font-medium'
                              : 'bg-[#FAF9F6] text-[#5E626B] border-[#E5E4DF]'
                          }`}
                        >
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

                    <h4 className="text-sm font-bold text-[#111214] tracking-tight">{day.title}</h4>
                    <p className="text-xs text-[#5E626B] leading-relaxed">{day.purpose}</p>

                    {/* Preserve colorful Z1-Z7 WorkoutBarChart */}
                    {day.workout && (
                      <div className="pt-1">
                        <WorkoutBarChart workout={day.workout} compact ftp={profile.ftp} />
                      </div>
                    )}

                    {/* Quiet Nutrition Line */}
                    <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EFECE6] text-[11px] space-y-1">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-semibold text-[#111214] num-tabular">{day.nutrition.icuNoteTitle}</span>
                        {day.nutrition.longRideRuleApplied && (
                          <span className="text-[10px] text-[#D94E1F] font-medium">≥3h 按实做功计算</span>
                        )}
                      </div>
                      <div className="text-[#5E626B] num-tabular">
                        碳水 {day.nutrition.carbLowG}–{day.nutrition.carbHighG}g ({day.nutrition.carbLowGPerKg}–{day.nutrition.carbHighGPerKg} g/kg) · 蛋白 {day.nutrition.proteinLowG}–{day.nutrition.proteinHighG}g · 脂肪 {day.nutrition.fatLowG}–{day.nutrition.fatHighG}g
                      </div>
                      {day.nutrition.fuellingSummary && (
                        <div className="text-[#8C9099] leading-relaxed">{day.nutrition.fuellingSummary}</div>
                      )}
                    </div>
                  </div>

                  {/* Action Footer */}
                  <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#F1F0EB] flex-wrap text-xs">
                    {day.workout && (
                      <>
                        <button
                          type="button"
                          onClick={() => onEditWorkoutInCustomForm(day.workout!)}
                          className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-[#5E626B] hover:text-[#111214]"
                        >
                          微调
                        </button>
                        <button
                          type="button"
                          onClick={() => setSyncDaySheet({ day, tab: 'cheat' })}
                          className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] font-medium"
                        >
                          速记卡
                        </button>
                        <button
                          type="button"
                          onClick={() => setSyncDaySheet({ day, tab: 'export' })}
                          className="px-3 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white font-medium"
                        >
                          {icuConnected ? '同步码表 / ICU' : '同步到码表'}
                        </button>
                      </>
                    )}
                    {icuConnected && (
                      <button
                        type="button"
                        onClick={() => setPendingPushDay({ day, kind: 'note' })}
                        className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214]"
                      >
                        营养 NOTE
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <SyncToDeviceSheet
        open={syncDaySheet !== null}
        workout={syncDaySheet?.day.workout || null}
        ftp={profile.ftp}
        defaultDate={syncDaySheet?.day.date}
        initialTab={syncDaySheet?.tab || 'export'}
        icuConnected={icuConnected}
        onClose={() => setSyncDaySheet(null)}
        onGoConnect={onGoConnect}
      />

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
            <pre className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[11px] text-[#5E626B] whitespace-pre-wrap font-sans">
              {pendingPushDay.day.nutrition.icuNoteBody}
            </pre>
            <p>仅写入独立 NOTE，绝不触碰当日 WORKOUT。</p>
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
