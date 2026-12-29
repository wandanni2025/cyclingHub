import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { analyzeGpxRoute } from '../utils/gpxAnalyzer';
import { WorkoutBarChart } from './WorkoutBarChart';
import { ConfirmDialog } from './ConfirmDialog';
import type {
  AthleteProfile,
  CoachGoalMode,
  GpxRouteProfile,
  GpxSpecialtyRecommendation,
  HexagonDimensionKey,
  PlanChatMessage,
  PlanDayItem,
  PlanDayQuickAction,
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
  coachPreset?: {
    limiter: HexagonDimensionKey;
    durationWeeks?: number;
    nonce: number;
  } | null;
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
  { type: 'climb', label: '爬坡赛 / 刷 PR', name: '经典长爬坡挑战', distanceKm: 35, elevationM: 1150 },
  { type: 'gran_fondo', label: '格兰芬多', name: '格兰芬多耐力赛', distanceKm: 120, elevationM: 1650 },
  { type: 'lake_endurance', label: '环湖耐力', name: '环湖长距离巡航', distanceKm: 138, elevationM: 980 },
  { type: 'criterium', label: '绕圈 / 起伏拉扯', name: '城市绕圈变速赛', distanceKm: 48, elevationM: 220 },
];

const LIMITER_OPTIONS: Array<{
  key: HexagonDimensionKey;
  short: string;
  planTitle: string;
}> = [
  { key: 'threshold', short: 'FTP 阈值', planTitle: 'FTP 乳酸阈值突破计划' },
  { key: 'climbing', short: '爬坡专项', planTitle: '爬坡功重比与扭矩提升计划' },
  { key: 'vo2max', short: 'VO2max 摄氧', planTitle: '5m 最大摄氧天花板突破计划' },
  { key: 'durability', short: '长距离耐久', planTitle: '长距离有氧抗衰减提升计划' },
  { key: 'anaerobic', short: '无氧能力', planTitle: '1m 无氧拉扯与清酸强化计划' },
  { key: 'sprint', short: '冲刺爆发', planTitle: '神经肌肉高踏频冲刺提升计划' },
];

const IMPROVEMENT_WEEK_OPTIONS = [4, 6, 8, 12] as const;
const FREE_VISIBLE_DIM_KEYS = new Set<HexagonDimensionKey>(['threshold', 'durability']);

const WEEKDAY_LABELS = [
  [1, '周一', '一'],
  [2, '周二', '二'],
  [3, '周三', '三'],
  [4, '周四', '四'],
  [5, '周五', '五'],
  [6, '周六', '六'],
  [7, '周日', '日'],
] as const;

function defaultFutureDate(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatHm(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = Math.round(totalMin % 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function GpxElevationSvg({ gpx }: { gpx: GpxRouteProfile }) {
  const pts = gpx.profilePoints;
  if (!pts || pts.length < 2) return null;

  const width = 460;
  const height = 84;
  const padX = 4;
  const padTop = 8;
  const padBot = 14;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBot;

  const maxKm = Math.max(0.5, pts[pts.length - 1][0]);
  const minE = gpx.minEleM;
  const maxE = Math.max(minE + 30, gpx.maxEleM);
  const eleSpan = maxE - minE;

  const toX = (km: number) => padX + (Math.max(0, Math.min(maxKm, km)) / maxKm) * plotW;
  const toY = (ele: number) => padTop + plotH - ((ele - minE) / eleSpan) * plotH;
  const baseY = padTop + plotH;

  const lineCoords = pts.map(([km, ele]) => `${toX(km).toFixed(1)},${toY(ele).toFixed(1)}`);
  const areaPoints = `${toX(0).toFixed(1)},${baseY.toFixed(1)} ${lineCoords.join(' ')} ${toX(maxKm).toFixed(1)},${baseY.toFixed(1)}`;
  const polylinePoints = lineCoords.join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-[78px] block select-none"
      role="img"
      aria-label={`${gpx.routeName} 海拔地形剖面图`}
    >
      {/* Subtle baseline */}
      <line x1={padX} y1={baseY} x2={width - padX} y2={baseY} stroke="#E5E5E0" strokeWidth={1} />

      {/* Full terrain silhouette */}
      <polygon points={areaPoints} fill="rgba(24, 24, 27, 0.06)" />

      {/* Highlighted climb segments in terracotta */}
      {gpx.climbs.map((c) => {
        const sub = pts.filter(([km]) => km >= c.startKm - 0.15 && km <= c.endKm + 0.15);
        if (sub.length < 2) return null;
        const subLine = sub.map(([km, ele]) => `${toX(km).toFixed(1)},${toY(ele).toFixed(1)}`);
        const subArea = `${toX(sub[0][0]).toFixed(1)},${baseY.toFixed(1)} ${subLine.join(' ')} ${toX(sub[sub.length - 1][0]).toFixed(1)},${baseY.toFixed(1)}`;
        return (
          <g key={c.index}>
            <polygon points={subArea} fill="rgba(217, 78, 31, 0.18)" />
            <polyline
              points={subLine.join(' ')}
              fill="none"
              stroke="#D94E1F"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        );
      })}

      {/* Primary elevation ridgeline */}
      <polyline
        points={polylinePoints}
        fill="none"
        stroke="#3F3F46"
        strokeWidth={1.35}
        strokeLinejoin="round"
        strokeOpacity={0.65}
      />

      {/* Axis labels */}
      <text x={padX + 1} y={height - 2} fontSize="9.5" fill="#A1A1AA">
        0 km
      </text>
      <text x={width / 2} y={height - 2} textAnchor="middle" fontSize="9.5" fill="#A1A1AA">
        {Math.round(maxKm / 2)} km · 最高 {gpx.maxEleM}m
      </text>
      <text x={width - padX - 1} y={height - 2} textAnchor="end" fontSize="9.5" fill="#A1A1AA">
        {gpx.distanceKm} km
      </text>
    </svg>
  );
}

export function RacePlanView({
  profile,
  activePlan,
  icuConnected,
  embedded = false,
  coachPreset = null,
  onPlanUpdated,
  onGoCalendar,
  onEditWorkoutInCustomForm,
  onSelectWorkout,
  onOpenPro,
  onGoConnect,
}: RacePlanViewProps) {
  const gpxInputId = useId();
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  const [goalMode, setGoalMode] = useState<CoachGoalMode>(activePlan?.input.goalMode || 'race');
  const [targetLimiter, setTargetLimiter] = useState<HexagonDimensionKey>(
    activePlan?.input.targetLimiter || 'threshold'
  );
  const [durationWeeks, setDurationWeeks] = useState<number>(activePlan?.input.durationWeeks || 6);

  const [raceType, setRaceType] = useState<RaceType>(activePlan?.input.raceType || 'climb');
  const [raceName, setRaceName] = useState(activePlan?.input.raceName || '经典长爬坡挑战');
  const [raceDate, setRaceDate] = useState(activePlan?.input.raceDate || defaultFutureDate(56));
  const [distanceKm, setDistanceKm] = useState(activePlan?.input.distanceKm || 35);
  const [elevationM, setElevationM] = useState(activePlan?.input.elevationM || 1150);
  const [weeklyHours, setWeeklyHours] = useState(activePlan?.input.weeklyHours || 8.5);
  const [availableDays, setAvailableDays] = useState<number[]>(
    activePlan?.input.availableDays || [2, 4, 6, 7]
  );
  const [strengthDays, setStrengthDays] = useState<number[]>(activePlan?.input.strengthDays || [3]);
  const [weekendHardRide, setWeekendHardRide] = useState(activePlan?.input.weekendHardRide ?? true);
  const [coachNotes, setCoachNotes] = useState(activePlan?.input.coachNotes || '');

  // Real-time GPX route terrain state & matched specialty workouts
  const [gpxProfile, setGpxProfile] = useState<GpxRouteProfile | null>(
    activePlan?.input.gpxProfile || null
  );
  const [gpxRecs, setGpxRecs] = useState<GpxSpecialtyRecommendation[]>([]);
  const [gpxRecsLoading, setGpxRecsLoading] = useState(false);
  const [gpxError, setGpxError] = useState<string | null>(null);
  const [gpxDragActive, setGpxDragActive] = useState(false);
  const rawGpxXmlRef = useRef<{ xml: string; fileName: string } | null>(null);

  // Plan feedback revision & single-day quick tweak states
  const [reviseInput, setReviseInput] = useState('');
  const [revisingPlan, setRevisingPlan] = useState(false);
  const [revisionBanner, setRevisionBanner] = useState<{
    reply: string;
    changesSummary: string[];
  } | null>(null);
  const [busyDayDate, setBusyDayDate] = useState<string | null>(null);

  // 90-day + 30-day physiological ability, volume & limiter assessment
  const [audit30d, setAudit30d] = useState<TrainingAudit30d | null>(null);
  const [auditLoading, setAuditLoading] = useState(true);

  const buildWelcomeMsg = (audit?: TrainingAudit30d | null): PlanChatMessage => {
    const w90 = audit?.window90d;
    const ab = audit?.abilityProfile;
    if (audit && (w90 ? w90.totalRides : audit.totalRides) > 0) {
      const cpList = (w90?.cpPeaks90d?.length ? w90.cpPeaks90d : audit.cpPeaks)
        .filter((c) => c.key === '300' || c.key === '1200')
        .map((c) => `${c.label} ${c.watts}W`)
        .join(' / ');
      const eFtpText = ab?.estimatedFtp ? `，估算 eFTP ${ab.estimatedFtp}W` : '';
      return {
        role: 'assistant',
        content: `已读取你近 90 天的训练与能力：${audit.coachOpeningInsight}${
          cpList ? `（90天峰值 ${cpList}${eFtpText}）` : ''
        }\n你可以上传比赛 .GPX 路书让我实时解析坡段定制备赛，或直接让我针对你的短板定制个人提升计划。`,
      };
    }
    return {
      role: 'assistant',
      content: `当前基准 FTP ${profile.ftp}W / ${profile.weightKg}kg。你可以上传比赛 .GPX 路书分析地形备赛，或告诉我你想补强的个人能力短板与每周可骑时间，我为你定制周期计划。`,
    };
  };

  const [chatMessages, setChatMessages] = useState<PlanChatMessage[]>(() => [buildWelcomeMsg(null)]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [syncedFromChat, setSyncedFromChat] = useState(false);
  const [hasUnreadCoachAnalysis, setHasUnreadCoachAnalysis] = useState(false);
  const [mobileAuditOpen, setMobileAuditOpen] = useState(false);
  const [mobileStudioTab, setMobileStudioTab] = useState<'plan' | 'chat' | 'params'>(() =>
    activePlan ? 'plan' : 'chat'
  );
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const analyzedGpxKeyRef = useRef<string | null>(null);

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
        const baseHours = res.audit.window90d?.avgWeeklyHours ?? res.audit.avgWeeklyHours;
        if (!activePlan && baseHours >= 3) {
          const suggested = Math.min(20, Math.max(4, Math.round(baseHours * 2) / 2));
          setWeeklyHours(suggested);
        }
        if (!activePlan && !coachPreset && res.audit.abilityProfile?.limiter.key) {
          setTargetLimiter(res.audit.abilityProfile.limiter.key);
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

  // Re-evaluate uploaded GPX climb durations whenever rider FTP or body weight changes
  useEffect(() => {
    if (!rawGpxXmlRef.current) return;
    try {
      const updated = analyzeGpxRoute(rawGpxXmlRef.current.xml, {
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        fileName: rawGpxXmlRef.current.fileName,
      });
      setGpxProfile(updated);
    } catch {
      // keep previous profile
    }
  }, [profile.ftp, profile.weightKg]);

  // Fetch concrete GPX specialty recommended workouts whenever a GPX route is parsed or loaded
  useEffect(() => {
    if (!gpxProfile) {
      setGpxRecs([]);
      return;
    }
    let active = true;
    setGpxRecsLoading(true);
    apiClient
      .getGpxRecommendations(gpxProfile)
      .then((res) => {
        if (active) setGpxRecs(res.recommendations || []);
      })
      .catch(() => {
        if (active) setGpxRecs([]);
      })
      .finally(() => {
        if (active) setGpxRecsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [gpxProfile]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessages, chatBusy]);

  const applyPreset = (p: (typeof RACE_PRESETS)[number]) => {
    setGoalMode('race');
    setRaceType(p.type);
    if (!gpxProfile) {
      setRaceName(p.name);
      setDistanceKm(p.distanceKm);
      setElevationM(p.elevationM);
    }
  };

  const selectImprovementLimiter = (limKey: HexagonDimensionKey, weeks = durationWeeks) => {
    setGoalMode('improvement');
    setTargetLimiter(limKey);
    setDurationWeeks(weeks);
    const meta = LIMITER_OPTIONS.find((o) => o.key === limKey);
    if (meta) {
      setRaceName(`${meta.short} ${weeks} 周定向突破`);
    }
  };

  // Apply external jump preset from Hexagon Radar ("AI 4 周补强方案" -> AI 教练)
  useEffect(() => {
    if (!coachPreset) return;
    const weeks = coachPreset.durationWeeks || 4;
    selectImprovementLimiter(coachPreset.limiter, weeks);
    setMobileStudioTab('params');
    const meta = LIMITER_OPTIONS.find((o) => o.key === coachPreset.limiter);
    setToast({
      type: 'ok',
      text: `已从能力雷达带入第一短板「${meta?.short || coachPreset.limiter}」（${weeks} 周定向补强），可直接点击下方生成计划或先和 AI 教练沟通`,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coachPreset?.nonce]);

  const handleQuickTailorLimiter = () => {
    const limKey = audit30d?.abilityProfile?.limiter.key || 'threshold';
    const base90h = audit30d?.window90d?.avgWeeklyHours || 0;
    if (base90h >= 3) {
      setWeeklyHours(Math.min(20, Math.max(4.5, Math.round(base90h * 1.08 * 2) / 2)));
    }
    selectImprovementLimiter(limKey, 6);
    setMobileStudioTab('params');
    analytics.track('coach_quick_limiter_select', { limiter: limKey });
    setToast({
      type: 'ok',
      text: `已按你近 90 天第一短板预填 6 周提升方案参数，可直接点击生成或微调可骑日`,
    });
  };

  const handleGpxFile = async (file: File | undefined | null) => {
    if (!file) return;
    setGpxError(null);
    if (file.size > 18 * 1024 * 1024) {
      setGpxError('GPX 文件过大（超过 18MB），请上传单场赛事或路线 GPX');
      return;
    }
    try {
      const xmlText = await file.text();
      const parsed = analyzeGpxRoute(xmlText, {
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        fileName: file.name,
      });
      rawGpxXmlRef.current = { xml: xmlText, fileName: file.name };
      setGoalMode('race');
      setGpxProfile(parsed);
      setRaceName(parsed.routeName);
      setDistanceKm(Math.max(5, Math.round(parsed.distanceKm)));
      setElevationM(parsed.elevationGainM);
      setRaceType(parsed.recommendedRaceType);
      analytics.track('coach_gpx_analyzed', {
        distanceKm: parsed.distanceKm,
        elevationGainM: parsed.elevationGainM,
        climbCount: parsed.climbs.length,
        recommendedRaceType: parsed.recommendedRaceType,
      });
      setToast({
        type: 'ok',
        text: `已解析路书「${parsed.routeName}」：${parsed.distanceKm} km / ↗${parsed.elevationGainM} m，AI 教练正在结合你的近 90 天数据解读路书并准备策略建议`,
      });
      // Automatically start Step 1 GPX roadbook + limiter diagnosis in AI Coach chat with fresh parsed GPX
      const gpxKey = `${parsed.routeName}_${parsed.distanceKm}_${parsed.elevationGainM}`;
      analyzedGpxKeyRef.current = gpxKey;
      void handleSendChat(
        `请帮我深度分析刚上传的「${parsed.routeName}」GPX 路书地形，结合我近 90 天的能力与短板评估赛道重点，再和我确认备赛策略`,
        {
          resetHistory: true,
          overrideInput: {
            goalMode: 'race',
            raceName: parsed.routeName,
            raceType: parsed.recommendedRaceType,
            distanceKm: Math.max(5, Math.round(parsed.distanceKm)),
            elevationM: parsed.elevationGainM,
            gpxProfile: parsed,
          },
          markUnreadOnMobile: true,
        }
      );
    } catch (err: any) {
      setGpxError(err?.message || 'GPX 解析失败，请检查文件格式');
    }
  };

  const clearGpxProfile = () => {
    rawGpxXmlRef.current = null;
    analyzedGpxKeyRef.current = null;
    setGpxProfile(null);
    setGpxError(null);
  };

  const toggleDay = (list: number[], setter: (v: number[]) => void, day: number) => {
    setter(list.includes(day) ? list.filter((d) => d !== day) : [...list, day].sort((a, b) => a - b));
  };

  const chatStarters = useMemo(() => {
    const limShort = audit30d?.abilityProfile?.limiter.shortLabel || 'FTP 阈值';
    const items: Array<{ label: string; prompt: string }> = [
      {
        label: `补强 90 天短板（${limShort}）`,
        prompt: `结合我近 90 天的训练量与六维能力短板（${limShort}），帮我评估当前体能并排一份 6 周个人短板提升计划`,
      },
    ];
    if (gpxProfile) {
      items.unshift({
        label: '深度解读已上传 GPX 路书',
        prompt: `结合我刚上传的「${gpxProfile.routeName}」GPX 地形坡段与我近 90 天的能力短板，分析完赛配速风险并给出训练安排建议`,
      });
    } else {
      items.push({
        label: '120km 格兰芬多备赛',
        prompt: '2个月后有场 120km 格兰芬多（爬升 1600m），工作日最多 1 小时骑行台，周六固定跟车队团练',
      });
    }
    items.push({
      label: '评估近 90 天能力与恢复',
      prompt: '先深度复盘我近 90 天的训练量趋势、功率峰值、强弱项与近期疲劳度，建议我下一阶段周训练量定多少合适',
    });
    return items;
  }, [audit30d, gpxProfile]);

  const handleSendChat = async (
    presetText?: string,
    opts?: {
      resetHistory?: boolean;
      overrideInput?: Partial<RacePlanInput>;
      markUnreadOnMobile?: boolean;
    }
  ) => {
    const text = (presetText ?? chatInput).trim();
    if (!text || chatBusy) return;
    const baseHistory = opts?.resetHistory ? [buildWelcomeMsg(audit30d)] : chatMessages;
    const nextHistory: PlanChatMessage[] = [...baseHistory, { role: 'user', content: text }];
    const effectiveInput: Partial<RacePlanInput> = {
      goalMode,
      targetLimiter,
      durationWeeks,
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
      gpxProfile,
      ...(opts?.overrideInput || {}),
    };
    analytics.track('plan_chat_send', {
      isStarter: Boolean(presetText),
      msgCount: nextHistory.length,
      charLen: text.length,
      goalMode: effectiveInput.goalMode,
      hasGpx: Boolean(effectiveInput.gpxProfile),
    });
    setChatMessages(nextHistory);
    if (!presetText) setChatInput('');
    setChatBusy(true);
    setToast(null);
    try {
      const res = await apiClient.chatForPlan({
        messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        currentInput: effectiveInput,
      });

      if (res.audit) setAudit30d(res.audit);
      const p = res.extractedPatch || {};
      let patched = false;
      if (p.goalMode) { setGoalMode(p.goalMode); patched = true; }
      if (p.targetLimiter) { setTargetLimiter(p.targetLimiter); patched = true; }
      if (typeof p.durationWeeks === 'number') { setDurationWeeks(p.durationWeeks); patched = true; }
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
      if (opts?.markUnreadOnMobile) setHasUnreadCoachAnalysis(true);

      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          patchSummary: res.patchSummary,
          suggestedReplies: res.suggestedReplies,
          stage: res.stage,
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
      const effectiveRaceDate =
        goalMode === 'improvement' ? defaultFutureDate(durationWeeks * 7 - 1) : raceDate;
      const input: RacePlanInput = {
        goalMode,
        targetLimiter: goalMode === 'improvement' ? targetLimiter : audit30d?.abilityProfile?.limiter.key,
        durationWeeks: goalMode === 'improvement' ? durationWeeks : undefined,
        raceName:
          raceName.trim() ||
          (goalMode === 'improvement'
            ? `${LIMITER_OPTIONS.find((l) => l.key === targetLimiter)?.short || '能力'} ${durationWeeks} 周提升`
            : '个性化骑行目标'),
        raceDate: effectiveRaceDate,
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
        gpxProfile: goalMode === 'race' ? gpxProfile : null,
      };
      const res = await apiClient.generatePlan(input, true);
      analytics.track('plan_generate', {
        goalMode: input.goalMode,
        targetLimiter: input.targetLimiter,
        hasGpx: Boolean(input.gpxProfile),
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
      setMobileStudioTab('plan');
      setToast({
        type: 'ok',
        text: `已生成 ${res.plan.totalWeeks} 周个性化方案预览 · 请审阅后点击「应用到训练日历」`,
      });
      window.setTimeout(() => {
        if (window.innerWidth >= 1024) {
          planPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }, 90);
    } catch (e: any) {
      analytics.track('plan_generate', {
        goalMode,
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
        text: '已从训练日历撤回该方案，你可继续在此调整参数或重新应用',
      });
    } catch (e: any) {
      setToast({ type: 'err', text: e?.message || '撤回失败' });
    } finally {
      setUnapplyingPlan(false);
    }
  };

  const handleRevisePlan = async (presetFeedback?: string) => {
    const text = (presetFeedback ?? reviseInput).trim();
    if (!text || revisingPlan || !activePlan) return;
    setRevisingPlan(true);
    setToast(null);
    try {
      const res = await apiClient.revisePlanWithAi({
        feedback: text,
        selectedWeek,
      });
      analytics.track('plan_ai_revise', {
        isQuickChip: Boolean(presetFeedback),
        selectedWeek,
        mode: res.mode,
        changeCount: res.changesSummary.length,
        ok: true,
      });
      onPlanUpdated(res.plan);
      setRevisionBanner({
        reply: res.reply,
        changesSummary: res.changesSummary,
      });
      if (!presetFeedback) setReviseInput('');
    } catch (e: any) {
      analytics.track('plan_ai_revise', { selectedWeek, ok: false });
      setToast({ type: 'err', text: e?.message || '修改计划失败，请稍后重试' });
    } finally {
      setRevisingPlan(false);
    }
  };

  const handleDayQuickAction = async (date: string, action: PlanDayQuickAction) => {
    if (busyDayDate || !activePlan) return;
    setBusyDayDate(date);
    setToast(null);
    try {
      const res = await apiClient.applyPlanDayAction({ date, action });
      analytics.track('plan_day_quick_action', { date, action, ok: true });
      onPlanUpdated(res.plan);
      setRevisionBanner({
        reply: res.summary,
        changesSummary: [res.summary],
      });
    } catch (e: any) {
      analytics.track('plan_day_quick_action', { date, action, ok: false });
      setToast({ type: 'err', text: e?.message || '单日调课失败' });
    } finally {
      setBusyDayDate(null);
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

  const w90 = audit30d?.window90d;
  const ab = audit30d?.abilityProfile;
  const has90dRides = Boolean(w90 ? w90.totalRides > 0 : audit30d && audit30d.totalRides > 0);
  const trendBuckets = w90?.monthlyBuckets || audit30d?.weeklyBuckets || [];

  return (
    <div className="space-y-3.5 sm:space-y-5">
      {/* Always-mounted file input so "+ GPX" labels work from BOTH Chat and Params tabs on iOS Safari */}
      <input
        id={gpxInputId}
        type="file"
        accept=".gpx,application/gpx+xml,text/xml,.xml"
        onChange={(e) => {
          const f = e.target.files?.[0];
          void handleGpxFile(f);
          e.target.value = '';
        }}
        className="sr-only-live"
      />

      {/* Standalone Header (omitted when embedded inside CalendarHubView to avoid duplicate <h1>) */}
      {!embedded && (
        <section className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="font-editorial text-xl sm:text-2xl font-bold text-[#18181B]">AI 教练</h1>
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

      {/* 90-Day Comprehensive Ability, Volume & 6D Limiter Assessment Sheet (compact collapsible summary on mobile, always expanded on desktop) */}
      <section className="p-3.5 sm:px-5 sm:py-4 rounded-[18px] sm:rounded-[20px] bg-white text-xs">
        {auditLoading && !audit30d ? (
          <span className="text-[11px] text-[#8C9099]">正在综合评估近 90 天训练量、功率曲线与六维短板…</span>
        ) : has90dRides && audit30d ? (
          <div className="space-y-3">
            {/* Mobile Compact 1-Row Disclosure Header (< lg) */}
            <button
              type="button"
              aria-expanded={mobileAuditOpen}
              onClick={() => setMobileAuditOpen((v) => !v)}
              className="lg:hidden w-full flex items-center justify-between gap-2 text-left min-h-[32px] touch-manipulation"
            >
              <div className="flex items-center gap-2 min-w-0 flex-wrap text-[12px] text-[#52525B] num-tabular">
                <span className="px-2 py-0.5 rounded-md bg-[#FFF4F0] text-[#D94E1F] text-[11px] font-semibold shrink-0">
                  {audit30d.statusTag}
                </span>
                <span className="shrink-0">
                  周均 <strong className="text-[#18181B]">{w90 ? w90.avgWeeklyHours : audit30d.avgWeeklyHours}h</strong>
                </span>
                {ab?.limiter && (
                  <span className="truncate">
                    短板 <strong className="text-[#D94E1F]">{ab.limiter.shortLabel}</strong>
                  </span>
                )}
              </div>
              <span className="text-[11px] text-[#A1A1AA] shrink-0">
                {mobileAuditOpen ? '收起 ▴' : '90天评估 ▾'}
              </span>
            </button>

            <div className={`${mobileAuditOpen ? 'block pt-2.5 border-t border-[#F2F2EE]' : 'hidden'} lg:block lg:pt-0 lg:border-t-0 space-y-3`}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 flex-wrap text-[11.5px] text-[#5E626B] num-tabular">
                  <span className="hidden lg:inline-block px-2 py-0.5 rounded-md bg-[#FFF4F0] text-[#D94E1F] font-semibold">
                    {audit30d.statusTag}
                  </span>
                  <span>
                    近 90 天 <strong className="text-[#18181B]">{w90 ? w90.totalRides : audit30d.totalRides}</strong> 场
                  </span>
                  <span>
                    周均 <strong className="text-[#18181B]">{w90 ? w90.avgWeeklyHours : audit30d.avgWeeklyHours}h</strong>
                  </span>
                  <span>
                    周均 <strong className="text-[#18181B]">{w90 ? w90.avgWeeklyTss : audit30d.avgWeeklyTss}</strong> TSS
                  </span>
                  <span>
                    最长 <strong className="text-[#18181B]">{w90 ? w90.longestRideMin : audit30d.longestRideMin}m</strong>
                  </span>
                  {ab?.estimatedFtp && (
                    <span>
                      估算 eFTP <strong className="text-[#18181B]">{ab.estimatedFtp}W</strong>
                    </span>
                  )}
                </div>

                <div
                  className={`grid ${
                    trendBuckets.length === 3 ? 'grid-cols-3 sm:w-52' : 'grid-cols-4 sm:w-56'
                  } gap-2.5 shrink-0`}
                >
                  {trendBuckets.map((bk, bi) => {
                    const maxH = Math.max(1, ...trendBuckets.map((b) => b.hours));
                    const pct = Math.round((bk.hours / maxH) * 100);
                    const isLatest = bi === trendBuckets.length - 1;
                    return (
                      <div key={bk.label} className="space-y-1">
                        <div className="flex items-center justify-between text-[10px] text-[#A1A1AA] num-tabular">
                          <span>{bk.label}</span>
                          <span className="text-[#18181B] font-medium">{bk.hours}h</span>
                        </div>
                        <div className="h-1 rounded-full bg-[#EFEFED] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${isLatest ? 'bg-[#D94E1F]' : 'bg-[#646B78]'}`}
                            style={{ width: `${Math.max(bk.hours > 0 ? 10 : 0, pct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {ab && (
                <div className="pt-2.5 border-t border-[#F2F2EE] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex items-center gap-2 flex-wrap text-[#52525B]">
                    <span>
                      画像 <strong className="text-[#18181B] font-semibold">{ab.riderType}</strong>
                    </span>
                    <span className="text-[#D4D4D8]">·</span>
                    <span>
                      优势{' '}
                      <strong className="text-[#18181B] font-medium">
                        {ab.strength.shortLabel}
                        {isPro || FREE_VISIBLE_DIM_KEYS.has(ab.strength.key)
                          ? ` (Top ${Math.max(1, Math.round(100 - ab.strength.percentile))}%)`
                          : ''}
                      </strong>
                    </span>
                    <span className="text-[#D4D4D8]">·</span>
                    <span>
                      第一短板{' '}
                      <strong className="text-[#D94E1F] font-semibold">{ab.limiter.label}</strong>
                    </span>
                    <span className="text-[#A1A1AA]">
                      （次短板：{ab.secondaryLimiter.shortLabel}）
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleQuickTailorLimiter}
                    className="inline-flex items-center min-h-[36px] sm:min-h-0 text-left sm:text-right font-semibold text-[#D94E1F] hover:underline shrink-0 touch-manipulation"
                  >
                    按短板定制提升计划 →
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 w-full text-[11px] text-[#8C9099]">
            <span>近 90 天暂无同步骑行，当前按 FTP {profile.ftp}W 基准编排</span>
            <button type="button" onClick={onGoConnect} className="text-[#D94E1F] font-medium shrink-0 py-1">
              去同步 →
            </button>
          </div>
        )}
      </section>

      {/* Mobile Workspace Switcher: 2 tabs before plan generation, 3 tabs once a plan exists so mobile riders jump directly to their schedule without scrolling 800px of forms */}
      <div
        className={`segmented-track grid ${activePlan ? 'grid-cols-3' : 'grid-cols-2'} p-1 rounded-xl gap-1 lg:hidden`}
      >
        {activePlan && (
          <button
            type="button"
            onClick={() => setMobileStudioTab('plan')}
            className={`min-h-[40px] px-2 rounded-[9px] text-xs font-medium transition-all flex items-center justify-center gap-1 touch-manipulation ${
              mobileStudioTab === 'plan'
                ? 'segmented-btn-active'
                : 'text-[#5E626B] hover:text-[#111214]'
            }`}
          >
            <span>计划课表</span>
            {!isPlanApplied && <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setMobileStudioTab('chat');
            setHasUnreadCoachAnalysis(false);
          }}
          className={`min-h-[40px] px-2 rounded-[9px] text-xs font-medium transition-all flex items-center justify-center gap-1 touch-manipulation ${
            mobileStudioTab === 'chat'
              ? 'segmented-btn-active'
              : 'text-[#5E626B] hover:text-[#111214]'
          }`}
        >
          <span>AI 教练对话</span>
          {hasUnreadCoachAnalysis && mobileStudioTab !== 'chat' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileStudioTab('params')}
          className={`min-h-[40px] px-2 rounded-[9px] text-xs font-medium transition-all flex items-center justify-center gap-1 touch-manipulation ${
            mobileStudioTab === 'params'
              ? 'segmented-btn-active'
              : 'text-[#5E626B] hover:text-[#111214]'
          }`}
        >
          <span>目标与路书</span>
          {syncedFromChat && mobileStudioTab !== 'params' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
          )}
        </button>
      </div>

      {toast && (
        <div
          className={`px-3.5 py-2.5 rounded-2xl text-xs flex items-center justify-between gap-2.5 ${
            toast.type === 'ok'
              ? 'bg-white text-[#18181B]'
              : 'bg-[#FEF2F0] text-[#B42318]'
          }`}
        >
          <span className="leading-relaxed">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="关闭提示"
            className="text-[#A1A1AA] hover:text-[#18181B] shrink-0 p-1"
          >
            ✕
          </button>
        </div>
      )}

      {/* 2-Column Conversational AI Coach Studio — borderless gallery sheets */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-stretch">
        {/* Left: AI Coach Conversational Window */}
        <div
          className={`lg:col-span-7 bg-white rounded-[20px] p-4 sm:p-7 flex-col justify-between gap-3.5 sm:gap-4 ${
            mobileStudioTab === 'chat' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 sm:pb-3 border-b border-[#F2F2EE]">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold text-[#18181B] shrink-0">AI 教练一对一评估</h2>
              <span className="hidden sm:inline text-[11px] text-[#A1A1AA] truncate">
                基于近 90 天负荷与短板
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <label
                htmlFor={gpxInputId}
                className="inline-flex items-center min-h-[32px] px-2.5 rounded-lg bg-[#F7F7F5] hover:bg-[#EFEFED] text-[11px] font-medium text-[#18181B] cursor-pointer touch-manipulation"
              >
                {gpxProfile ? `GPX · 更换` : '+ 传 GPX'}
              </label>
              {chatMessages.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    analyzedGpxKeyRef.current = null;
                    setChatMessages([buildWelcomeMsg(audit30d)]);
                    setSyncedFromChat(false);
                  }}
                  className="min-h-[32px] px-1.5 text-xs text-[#A1A1AA] hover:text-[#18181B] shrink-0 touch-manipulation"
                >
                  重置
                </button>
              )}
            </div>
          </div>

          {gpxProfile && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FFF4F0]/70 text-[11.5px] lg:hidden">
              <span className="text-[#18181B] truncate">
                <strong className="text-[#D94E1F] mr-1">路书</strong>
                {gpxProfile.routeName} · {gpxProfile.distanceKm}km / ↗{gpxProfile.elevationGainM}m
              </span>
              <button
                type="button"
                onClick={() => setMobileStudioTab('params')}
                className="text-[#D94E1F] font-medium shrink-0"
              >
                看地形 →
              </button>
            </div>
          )}

          {/* Scrollable Messages (generous 54dvh height on phones + overscroll-contain so scrolling feels native) */}
          <div
            ref={chatScrollRef}
            className="flex-1 min-h-[250px] max-h-[54dvh] sm:max-h-[400px] overflow-y-auto overscroll-contain space-y-3 pr-0.5 sm:pr-1"
          >
            {chatMessages.map((m, idx) => {
              const isUser = m.role === 'user';
              const isLatestAssistant = !isUser && idx === chatMessages.length - 1;
              return (
                <div key={idx} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-2`}>
                  <div
                    className={`max-w-[94%] sm:max-w-[90%] rounded-2xl px-3.5 sm:px-4 py-2.5 sm:py-3 text-[13.5px] sm:text-[13px] leading-relaxed whitespace-pre-line ${
                      isUser
                        ? 'bg-[#EAEAE4] text-[#18181B] rounded-br-sm'
                        : 'bg-[#F7F7F5] text-[#3F3F46] rounded-bl-sm'
                    }`}
                  >
                    {m.content}
                  </div>

                  {!isUser && m.patchSummary && m.patchSummary.length > 0 && (
                    <div className="flex items-center gap-2 flex-wrap pl-1 text-[11px] text-[#71717A]">
                      <span>已同步参数：{m.patchSummary.join(' · ')}</span>
                    </div>
                  )}

                  {isLatestAssistant && m.suggestedReplies && m.suggestedReplies.length > 0 && !chatBusy && (
                    <div className="flex flex-col sm:flex-row sm:flex-wrap gap-1.5 pl-0.5 pt-0.5 w-full sm:w-auto max-w-[96%]">
                      {m.suggestedReplies.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => void handleSendChat(opt)}
                          className="chip-selectable min-h-[40px] sm:min-h-0 px-3.5 py-2 sm:py-1.5 rounded-xl sm:rounded-lg text-[13px] sm:text-xs text-left leading-snug hover:text-[#18181B] touch-manipulation"
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  )}

                  {isLatestAssistant && m.readyToGenerate && (
                    <div className="pl-0.5 pt-0.5 w-full sm:w-auto">
                      <button
                        type="button"
                        disabled={generating}
                        onClick={handleGenerate}
                        className="btn-primary w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2 sm:py-1.5 rounded-[10px] sm:rounded-[9px] text-xs font-medium disabled:opacity-50 touch-manipulation"
                      >
                        {generating ? '正在编排逐日课表…' : '确认课程概括，生成逐日课表 →'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {chatBusy && (
              <div className="flex items-start">
                <div className="px-3.5 py-2.5 rounded-2xl rounded-bl-sm bg-[#F7F7F5] text-xs text-[#A1A1AA] flex items-center gap-2">
                  <span className="inline-block w-3.5 h-3.5 border-2 border-[#E5E5E0] border-t-[#18181B] rounded-full animate-spin" />
                  <span>正在综合 90 天数据与地形评估…</span>
                </div>
              </div>
            )}
          </div>

          {/* Concise Topic Chips */}
          {chatMessages.length === 1 && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
              {chatStarters.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  disabled={chatBusy}
                  onClick={() => handleSendChat(s.prompt)}
                  className="chip-selectable min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs shrink-0 touch-manipulation"
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          {/* Chat Input Bar (16px font on mobile prevents iOS Safari zoom; 44px touch height) */}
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
              placeholder="说目标、路书策略或每周时间…"
              className="field flex-1 min-w-0 h-11 sm:h-9 px-3.5 rounded-[11px] sm:rounded-[10px] text-[16px] sm:text-xs"
            />
            <button
              type="submit"
              disabled={chatBusy || !chatInput.trim()}
              className="btn-primary sm:bg-[#F2F2EE] sm:hover:bg-[#E7E7E1] sm:text-[#18181B] h-11 sm:h-9 px-4 rounded-[11px] sm:rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-40 touch-manipulation"
            >
              发送
            </button>
          </form>
        </div>

        {/* Right: Dual-Mode Plan Parameter & Real-Time GPX Terrain Analyzer Sheet */}
        <div
          className={`lg:col-span-5 bg-white rounded-[20px] p-4 sm:p-7 flex-col justify-between gap-4 sm:gap-5 ${
            mobileStudioTab === 'params' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 pb-2.5 sm:pb-3 border-b border-[#F2F2EE]">
              <h2 className="text-sm font-semibold text-[#18181B]">个性化训练目标</h2>
              {syncedFromChat && (
                <span className="text-[11px] text-[#D94E1F] font-medium">已随对话更新</span>
              )}
            </div>

            {/* Dual Mode Switcher: Race / GPX Prep vs Personal Limiter Improvement */}
            <div className="segmented-track grid grid-cols-2 p-[3px] rounded-[10px] gap-0.5 text-xs">
              <button
                type="button"
                onClick={() => setGoalMode('race')}
                className={`min-h-[38px] sm:min-h-0 py-1.5 rounded-[8px] transition-all touch-manipulation ${
                  goalMode === 'race' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                赛事 / GPX 备赛
              </button>
              <button
                type="button"
                onClick={() => {
                  const lim = audit30d?.abilityProfile?.limiter.key || targetLimiter;
                  selectImprovementLimiter(lim, durationWeeks);
                }}
                className={`min-h-[38px] sm:min-h-0 py-1.5 rounded-[8px] transition-all touch-manipulation ${
                  goalMode === 'improvement' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                个人短板提升
              </button>
            </div>

            {goalMode === 'race' ? (
              <div className="space-y-3.5">
                {/* Real-Time GPX Upload & Terrain Analysis Card */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setGpxDragActive(true);
                  }}
                  onDragLeave={() => setGpxDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setGpxDragActive(false);
                    const file = e.dataTransfer.files?.[0];
                    void handleGpxFile(file);
                  }}
                  className={`rounded-2xl p-3.5 transition-colors ${
                    gpxDragActive ? 'bg-[#FFF4F0]' : 'bg-[#F7F7F5]'
                  }`}
                >
                  {!gpxProfile ? (
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-semibold text-[#18181B]">
                          上传比赛 / 路线 .GPX 路书
                        </div>
                        <p className="text-[11px] text-[#71717A] leading-snug">
                          实时识别海拔剖面、爬坡坡度与预计完赛耗时，自动匹配专项课表
                        </p>
                      </div>
                      <label
                        htmlFor={gpxInputId}
                        className="btn-surface min-h-[40px] sm:min-h-0 sm:h-8.5 px-3.5 sm:px-3 rounded-[10px] sm:rounded-[9px] text-xs font-medium inline-flex items-center shrink-0 cursor-pointer bg-white hover:bg-[#EFEFED] touch-manipulation"
                      >
                        选择 GPX
                      </label>
                    </div>
                  ) : (
                    <div className="space-y-2.5 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="px-1.5 py-0.5 rounded bg-[#D94E1F] text-white text-[10px] font-semibold">
                              GPX 已解析
                            </span>
                            <strong className="text-[#18181B] font-semibold truncate">
                              {gpxProfile.routeName}
                            </strong>
                          </div>
                          <div className="text-[11px] text-[#52525B] num-tabular mt-1">
                            {gpxProfile.distanceKm} km · ↗{gpxProfile.elevationGainM} m · 预计{' '}
                            <strong className="text-[#18181B]">{formatHm(gpxProfile.estimatedFinishMin)}</strong> · ~{gpxProfile.estimatedWorkKj} kJ
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0 text-xs sm:text-[11px]">
                          <label
                            htmlFor={gpxInputId}
                            className="text-[#71717A] hover:text-[#18181B] cursor-pointer py-1"
                          >
                            更换
                          </label>
                          <button
                            type="button"
                            onClick={clearGpxProfile}
                            className="text-[#A1A1AA] hover:text-[#B42318] py-1"
                          >
                            移除
                          </button>
                        </div>
                      </div>

                      {gpxProfile.hasElevation && (
                        <div className="rounded-xl bg-white px-2.5 pt-2 pb-1">
                          <GpxElevationSvg gpx={gpxProfile} />
                        </div>
                      )}

                      {gpxProfile.climbs.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10.5px] text-[#71717A] flex items-center justify-between gap-2 flex-wrap">
                            <span>识别 {gpxProfile.climbs.length} 段核心爬坡（{profile.ftp}W/{profile.weightKg}kg）</span>
                            {gpxProfile.lowCadenceTorqueNeeded && (
                              <span className="text-[#D94E1F] font-medium">最大 {gpxProfile.maxGradePct}% 需低踏频</span>
                            )}
                          </div>
                          <div className="space-y-1 max-h-28 overflow-y-auto overscroll-contain pr-0.5">
                            {gpxProfile.climbs.slice(0, 4).map((c) => (
                              <div
                                key={c.index}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white text-[11px] num-tabular"
                              >
                                <span className="truncate text-[#18181B]">
                                  <strong className="text-[#D94E1F] font-semibold mr-1">{c.category}</strong>
                                  km {c.startKm}–{c.endKm} · {c.lengthKm}km @ {c.avgGradePct}%
                                </span>
                                <span className="text-[#52525B] shrink-0">
                                  约 {c.estMinutes}m · {Math.round(c.targetPctFtp * 100)}%FTP
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2 pt-1 text-xs sm:text-[11px]">
                        <span className="text-[#71717A] truncate">{gpxProfile.terrainArchetype}</span>
                        <button
                          type="button"
                          onClick={() => {
                            const gpxKey = `${gpxProfile.routeName}_${gpxProfile.distanceKm}_${gpxProfile.elevationGainM}`;
                            setMobileStudioTab('chat');
                            setHasUnreadCoachAnalysis(false);
                            if (analyzedGpxKeyRef.current === gpxKey && chatMessages.length > 1) {
                              chatScrollRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              return;
                            }
                            analyzedGpxKeyRef.current = gpxKey;
                            void handleSendChat(
                              `请帮我深度分析刚上传的「${gpxProfile.routeName}」GPX 路书地形，结合我近 90 天的能力与短板评估赛道重点，再和我确认备赛策略`,
                              { resetHistory: true }
                            );
                          }}
                          className="min-h-[34px] sm:min-h-0 inline-flex items-center text-[#D94E1F] font-semibold hover:underline shrink-0 touch-manipulation"
                        >
                          {analyzedGpxKeyRef.current === `${gpxProfile.routeName}_${gpxProfile.distanceKm}_${gpxProfile.elevationGainM}` &&
                          chatMessages.length > 1
                            ? '查看 AI 路书解读 →'
                            : 'AI 解读路书 →'}
                        </button>
                      </div>
                    </div>
                  )}

                  {gpxError && (
                    <p className="mt-2 text-[11px] text-[#B42318]">{gpxError}</p>
                  )}
                </div>

                {/* Preset Race Archetypes */}
                <div className="grid grid-cols-2 sm:flex sm:items-center gap-1.5 sm:flex-wrap">
                  {RACE_PRESETS.map((p) => (
                    <button
                      key={p.type}
                      type="button"
                      onClick={() => applyPreset(p)}
                      className={`min-h-[36px] sm:min-h-0 px-2.5 py-1.5 sm:py-1 rounded-lg text-xs touch-manipulation ${
                        raceType === p.type ? 'chip-selected' : 'chip-selectable'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="col-span-2">
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">目标赛事 / 路线名称</label>
                    <input
                      type="text"
                      value={raceName}
                      onChange={(e) => setRaceName(e.target.value)}
                      className="field w-full h-11 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">目标日期</label>
                    <input
                      type="date"
                      value={raceDate}
                      onChange={(e) => setRaceDate(e.target.value)}
                      className="field w-full h-11 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">每周训练时长 (h)</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={3}
                      max={25}
                      step={0.5}
                      value={weeklyHours}
                      onChange={(e) => setWeeklyHours(Number(e.target.value))}
                      className="field w-full h-11 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">距离 (km)</label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={distanceKm}
                      onChange={(e) => setDistanceKm(Number(e.target.value))}
                      className="field w-full h-11 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">累计爬升 (m)</label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={elevationM}
                      onChange={(e) => setElevationM(Number(e.target.value))}
                      className="field w-full h-11 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3.5 text-xs">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] text-[#A1A1AA]">选择重点突破的能力维度</span>
                    {ab?.limiter && (
                      <span className="text-[10.5px] text-[#D94E1F]">
                        90天诊断短板：{ab.limiter.shortLabel}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {LIMITER_OPTIONS.map((opt) => {
                      const isPrimaryLim = ab?.limiter.key === opt.key;
                      const selected = targetLimiter === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => selectImprovementLimiter(opt.key, durationWeeks)}
                          className={`min-h-[40px] sm:min-h-0 px-3 py-2 rounded-[10px] text-xs flex items-center justify-between gap-1 touch-manipulation ${
                            selected ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          <span className="truncate">{opt.short}</span>
                          {isPrimaryLim && (
                            <span className="text-[10px] font-semibold text-[#D94E1F] shrink-0">
                              短板
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="block text-[11px] text-[#A1A1AA] mb-1">训练周期</span>
                    <div className="grid grid-cols-4 gap-1">
                      {IMPROVEMENT_WEEK_OPTIONS.map((wk) => (
                        <button
                          key={wk}
                          type="button"
                          onClick={() => selectImprovementLimiter(targetLimiter, wk)}
                          className={`h-11 sm:h-9 rounded-[9px] text-xs num-tabular touch-manipulation ${
                            durationWeeks === wk ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          {wk}周
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">每周训练时长 (h)</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={3}
                      max={25}
                      step={0.5}
                      value={weeklyHours}
                      onChange={(e) => setWeeklyHours(Number(e.target.value))}
                      className="field w-full h-11 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">训练计划名称</label>
                    <input
                      type="text"
                      value={raceName}
                      onChange={(e) => setRaceName(e.target.value)}
                      className="field w-full h-11 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-3 text-xs pt-3 border-t border-[#F2F2EE]">
              {/* Single-row 7-col thumb-friendly weekday grid on mobile */}
              <div className="space-y-1.5 sm:space-y-0 sm:flex sm:items-center sm:gap-1.5">
                <span className="block text-[11px] text-[#A1A1AA] sm:w-11 shrink-0">骑行日</span>
                <div className="grid grid-cols-7 sm:flex sm:items-center gap-1 sm:gap-1.5 sm:flex-wrap flex-1">
                  {WEEKDAY_LABELS.map(([num, label, shortLabel]) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => toggleDay(availableDays, setAvailableDays, num)}
                      className={`h-9 sm:h-auto sm:px-2 sm:py-1 rounded-lg sm:rounded-md text-xs sm:text-[11px] font-medium sm:font-normal touch-manipulation ${
                        availableDays.includes(num) ? 'chip-selected' : 'chip-selectable'
                      }`}
                    >
                      <span className="sm:hidden">{shortLabel}</span>
                      <span className="hidden sm:inline">{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 sm:space-y-0 sm:flex sm:items-center sm:gap-1.5">
                <span className="block text-[11px] text-[#A1A1AA] sm:w-11 shrink-0">力量日</span>
                <div className="grid grid-cols-7 sm:flex sm:items-center gap-1 sm:gap-1.5 sm:flex-wrap flex-1">
                  {WEEKDAY_LABELS.map(([num, label, shortLabel]) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => toggleDay(strengthDays, setStrengthDays, num)}
                      className={`h-9 sm:h-auto sm:px-2 sm:py-1 rounded-lg sm:rounded-md text-xs sm:text-[11px] font-medium sm:font-normal touch-manipulation ${
                        strengthDays.includes(num) ? 'chip-selected' : 'chip-selectable'
                      }`}
                    >
                      <span className="sm:hidden">{shortLabel}</span>
                      <span className="hidden sm:inline">{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center gap-2.5 min-h-[40px] sm:min-h-0 text-xs sm:text-[11px] text-[#71717A] cursor-pointer touch-manipulation">
                <input
                  type="checkbox"
                  checked={weekendHardRide}
                  onChange={(e) => setWeekendHardRide(e.target.checked)}
                  className="w-4 h-4 sm:w-3.5 sm:h-3.5 rounded accent-[#D94E1F] shrink-0"
                />
                <span>周末高强度团练自动替换周中质量课（不叠加）</span>
              </label>

              <div>
                <label className="block text-[11px] text-[#A1A1AA] mb-1">补充需求 / 限制备忘</label>
                <textarea
                  rows={2}
                  value={coachNotes}
                  onChange={(e) => setCoachNotes(e.target.value)}
                  placeholder="与 AI 教练沟通后会自动整理到这里，也可手动补充…"
                  className="field w-full px-3 py-2.5 sm:py-2 rounded-[10px] text-[16px] sm:text-xs resize-none"
                />
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[#F2F2EE]">
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerate}
              className="btn-primary w-full h-11 sm:h-10 rounded-[11px] sm:rounded-[10px] font-medium text-xs disabled:opacity-50 touch-manipulation"
            >
              {generating
                ? 'AI 教练正在编排周期计划…'
                : goalMode === 'improvement'
                  ? `生成 ${durationWeeks} 周短板提升计划`
                  : gpxProfile
                    ? '基于 GPX 地形与 90 天能力生成计划'
                    : '生成个性化备赛计划'}
            </button>
          </div>
        </div>
      </section>

      {/* GPX Terrain-Matched Specialty Recommended Courses (horizontal snap carousel on mobile, 2-col grid on desktop) */}
      {goalMode === 'race' && gpxProfile && (
        <section
          className={`bg-white rounded-[20px] p-4 sm:p-7 space-y-4 ${
            mobileStudioTab === 'chat' ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-[#F2F2EE]">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-[#18181B]">GPX 赛道专项推荐课程</h2>
                <span className="text-[11px] text-[#A1A1AA] num-tabular">
                  {gpxProfile.routeName} · {gpxProfile.climbs.length > 0 ? `${gpxProfile.climbs.length} 段核心坡` : `${gpxProfile.distanceKm} km 巡航`}
                </span>
              </div>
              <p className="text-xs text-[#71717A]">
                按路书坡段与 90 天短板自动匹配，左右滑动查看，生成计划时也会融入对应周期
              </p>
            </div>
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerate}
              className="btn-surface min-h-[38px] sm:min-h-0 sm:h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 self-start sm:self-center disabled:opacity-50 touch-manipulation"
            >
              {generating ? '编排中…' : '排进周期计划 →'}
            </button>
          </div>

          {gpxRecsLoading && gpxRecs.length === 0 ? (
            <div className="skeleton-surface grid grid-cols-1 md:grid-cols-2 gap-4" aria-busy="true">
              <div className="skeleton-block h-40 rounded-2xl" />
              <div className="skeleton-block h-40 rounded-2xl" />
            </div>
          ) : gpxRecs.length > 0 ? (
            <div className="flex md:grid md:grid-cols-2 gap-3.5 md:gap-4 overflow-x-auto md:overflow-visible snap-x snap-mandatory no-scrollbar -mx-1 px-1 pb-1">
              {gpxRecs.map((rec) => (
                <div
                  key={rec.id}
                  className="w-[84vw] max-w-[328px] md:w-auto md:max-w-none shrink-0 snap-start rounded-2xl bg-[#F7F7F5] p-4 flex flex-col justify-between space-y-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded-md font-semibold ${
                          rec.isGpxSimulation
                            ? 'bg-[#FFF4F0] text-[#D94E1F]'
                            : 'bg-white text-[#52525B]'
                        }`}
                      >
                        {rec.badge}
                      </span>
                      <span className="text-[#71717A] num-tabular">
                        {formatDuration(rec.workout.duration_seconds)} · NP{' '}
                        {Math.round(rec.workout.normalized_power_pct * 100)}%
                      </span>
                    </div>

                    <div>
                      <h3 className="text-[13.5px] font-semibold text-[#18181B] leading-snug">
                        {rec.workout.name}
                      </h3>
                      {rec.targetClimbLabel && (
                        <div className="text-[11px] text-[#D94E1F] font-medium mt-0.5 num-tabular">
                          {rec.targetClimbLabel}
                        </div>
                      )}
                    </div>

                    <p className="text-xs text-[#71717A] leading-relaxed">{rec.reason}</p>

                    <button
                      type="button"
                      onClick={() => onSelectWorkout?.(rec.workout)}
                      className="block w-full rounded-xl bg-white px-2.5 py-2 text-left"
                    >
                      <WorkoutBarChart workout={rec.workout} compact height={50} ftp={profile.ftp} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#EAEAE4] text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileStudioTab('chat');
                        void handleSendChat(
                          `关于推荐的 GPX 专项课「${rec.workout.name}」（${rec.badge}），结合我近 90 天状态应该怎么执行、强度或踏频要注意什么？`
                        );
                      }}
                      className="min-h-[36px] sm:min-h-0 inline-flex items-center text-[#71717A] hover:text-[#D94E1F] transition-colors touch-manipulation"
                    >
                      问 AI 怎么练
                    </button>
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => onEditWorkoutInCustomForm(rec.workout)}
                        className="min-h-[36px] sm:min-h-0 inline-flex items-center px-1.5 text-[#71717A] hover:text-[#18181B] touch-manipulation"
                      >
                        微调
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectWorkout?.(rec.workout)}
                        className="btn-surface bg-white hover:bg-[#EFEFED] min-h-[36px] sm:min-h-0 sm:h-7.5 px-3 rounded-[8px] font-medium touch-manipulation"
                      >
                        查看 / 导出
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      )}

      {/* Active / Preview Plan Display (dedicated top-level mobile tab when activePlan exists; always shown below studio on lg+) */}
      {activePlan && (
        <div
          ref={planPreviewRef}
          className={`space-y-4 sm:space-y-6 scroll-mt-16 ${
            mobileStudioTab === 'plan' ? 'block' : 'hidden lg:block'
          }`}
        >
          {activePlan.dynamicAdjustmentAlert && (
            <div className="px-4 sm:px-5 py-3.5 rounded-[16px] sm:rounded-[14px] bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[13px]">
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
                className="btn-surface min-h-[40px] sm:min-h-0 sm:h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 touch-manipulation"
              >
                应用替换
              </button>
            </div>
          )}

          {/* Clean 4-Phase Horizontal Timeline + Explicit Apply-to-Calendar Control */}
          <div className="bg-white rounded-[20px] p-4 sm:p-7 space-y-4 sm:space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 sm:pb-4 border-b border-[#F2F2EE]">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-editorial text-lg sm:text-xl font-bold text-[#18181B]">
                    {activePlan.input.goalMode === 'improvement'
                      ? activePlan.input.raceName
                      : `${activePlan.input.raceName} · ${activePlan.input.distanceKm} km / ↗${activePlan.input.elevationM} m`}
                  </h2>
                  {isPlanApplied ? (
                    <span className="px-2 py-0.5 rounded-md bg-[#ECFDF3] text-[#15803D] text-[11px] font-medium">
                      ✓ 已应用到日历
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md bg-[#FFF4F0] text-[#D94E1F] text-[11px] font-medium">
                      待应用预览
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#A1A1AA] num-tabular">
                  共 {activePlan.totalWeeks} 周（{planWorkoutDaysCount} 节骑行课）·{' '}
                  {activePlan.input.goalMode === 'improvement' ? '复测日' : '目标日'}{' '}
                  {activePlan.input.raceDate}
                  {activePlan.input.gpxProfile
                    ? ` · GPX ${activePlan.input.gpxProfile.climbs.length} 段坡`
                    : ''}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                {isPlanApplied ? (
                  <>
                    {onGoCalendar && (
                      <button
                        type="button"
                        onClick={() => onGoCalendar()}
                        className="btn-surface flex-1 sm:flex-none h-10 sm:h-9 px-3.5 rounded-[10px] text-xs font-medium touch-manipulation"
                      >
                        查看训练日历 →
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={unapplyingPlan}
                      onClick={handleUnapplyFromCalendar}
                      className="h-10 sm:h-9 px-3 rounded-[10px] text-xs text-[#71717A] hover:text-[#B42318] hover:bg-[#FEF2F0] disabled:opacity-50 transition-colors touch-manipulation"
                    >
                      {unapplyingPlan ? '撤回中…' : '撤回'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowApplyDialog(true)}
                    className="btn-primary w-full sm:w-auto h-11 sm:h-9 px-4 rounded-[11px] sm:rounded-[10px] text-xs font-semibold touch-manipulation"
                  >
                    应用到训练日历
                  </button>
                )}
              </div>
            </div>

            {/* Mobile: collapse phases + AI brief behind native <details> so revision bar & workouts appear immediately above the fold */}
            <details className="md:hidden group rounded-2xl bg-[#F7F7F5] px-3.5 py-2.5">
              <summary className="list-none flex items-center justify-between gap-2 text-xs font-medium text-[#18181B] cursor-pointer min-h-[28px] touch-manipulation">
                <span>周期阶段（{activePlan.phases.length} 期）与 AI 教练策略</span>
                <span className="text-[11px] text-[#A1A1AA] group-open:hidden">展开 ▾</span>
                <span className="text-[11px] text-[#A1A1AA] hidden group-open:inline">收起 ▴</span>
              </summary>
              <div className="pt-3 mt-2.5 border-t border-[#EAEAE4] space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  {activePlan.phases.map((p, idx) => (
                    <div key={p.phase} className="space-y-1">
                      <div className="text-xs font-semibold text-[#18181B]">
                        0{idx + 1} {p.label}{' '}
                        <span className="text-[#A1A1AA] font-normal num-tabular">({p.weeks}周)</span>
                      </div>
                      <p className="text-[11px] text-[#71717A] leading-snug">{p.focus}</p>
                    </div>
                  ))}
                </div>
                {activePlan.aiCoachBrief && (
                  <p className="text-xs text-[#52525B] leading-relaxed whitespace-pre-line pt-2.5 border-t border-[#EAEAE4]">
                    {activePlan.aiCoachBrief}
                  </p>
                )}
              </div>
            </details>

            {/* Desktop: full 4-phase horizontal timeline + brief */}
            <div className="hidden md:block space-y-5">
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
                      0{idx + 1} {p.label}{' '}
                      <span className="text-[#A1A1AA] font-normal num-tabular">({p.weeks}周)</span>
                    </div>
                    <p className="text-[11px] text-[#71717A] leading-snug">{p.focus}</p>
                  </div>
                ))}
              </div>

              {activePlan.aiCoachBrief && (
                <div className="pt-4 border-t border-[#F2F2EE] space-y-1.5">
                  <h3 className="text-xs font-semibold text-[#18181B]">AI 教练综合策略</h3>
                  <p className="text-[13px] text-[#71717A] leading-relaxed whitespace-pre-line">
                    {activePlan.aiCoachBrief}
                  </p>
                </div>
              )}
            </div>

            {/* Natural-Language Plan Revision Feedback Bar */}
            <div className="pt-3.5 sm:pt-4 border-t border-[#F2F2EE] space-y-2.5 sm:space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h3 className="text-xs font-semibold text-[#18181B]">
                  对当前课表提修改意见
                </h3>
                <span className="text-[11px] text-[#A1A1AA]">
                  按你的需求直接改课 · 营养同步重算
                </span>
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 text-xs">
                {[
                  '周中工作日课表压缩到 60 分钟以内',
                  `第 ${selectedWeek} 周强度降一档，偏恢复`,
                  '周末长骑改短到 2 小时',
                  '增加低踏频爬坡专项，减少纯 VO2',
                  ...(activePlan.input.gpxProfile ? ['排入一节 GPX 1:1 赛道核心坡段模拟课'] : []),
                  '把周三改成完全休息日',
                ].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={revisingPlan}
                    onClick={() => void handleRevisePlan(chip)}
                    className="chip-selectable min-h-[36px] sm:min-h-0 px-3 py-1.5 sm:py-1 rounded-lg shrink-0 disabled:opacity-50 touch-manipulation"
                  >
                    {chip}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRevisePlan();
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={reviseInput}
                  onChange={(e) => setReviseInput(e.target.value)}
                  placeholder="如：每周周三固定 3h 长坡 / 周四改甜区…"
                  className="field flex-1 min-w-0 h-11 sm:h-9.5 px-3.5 rounded-[11px] sm:rounded-[10px] text-[16px] sm:text-xs"
                />
                <button
                  type="submit"
                  disabled={revisingPlan || !reviseInput.trim()}
                  className="btn-primary h-11 sm:h-9.5 px-3.5 sm:px-4 rounded-[11px] sm:rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-45 touch-manipulation"
                >
                  <span className="sm:hidden">{revisingPlan ? '修改中…' : 'AI 修改'}</span>
                  <span className="hidden sm:inline">{revisingPlan ? '修改中…' : '让 AI 修改计划'}</span>
                </button>
              </form>

              {revisionBanner && (
                <div className="p-3.5 rounded-2xl bg-[#F7F7F5] space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[#3F3F46] leading-relaxed">{revisionBanner.reply}</p>
                    <button
                      type="button"
                      onClick={() => setRevisionBanner(null)}
                      aria-label="关闭修改提示"
                      className="text-[#A1A1AA] hover:text-[#18181B] shrink-0 p-1"
                    >
                      ✕
                    </button>
                  </div>
                  {revisionBanner.changesSummary.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {revisionBanner.changesSummary.map((item, i) => (
                        <span
                          key={i}
                          className="px-2.5 py-0.5 rounded-md bg-white text-[#18181B] text-[11px] font-medium num-tabular"
                        >
                          ✓ {item}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Week Tabs */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
            {weeks.map(([weekNum, wDays]) => {
              const phase = wDays[0]?.phase;
              const locked = !isPro && weekNum > 1;
              return (
                <button
                  key={weekNum}
                  type="button"
                  onClick={() => setSelectedWeek(weekNum)}
                  className={`min-h-[38px] sm:min-h-0 px-3.5 py-1.5 rounded-lg text-xs shrink-0 num-tabular touch-manipulation ${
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
            <div className="bg-white rounded-[20px] p-8 sm:p-10 text-center space-y-3">
              <h3 className="text-base font-semibold text-[#18181B]">
                升级 Pro 解锁第 {selectedWeek}–{activePlan.totalWeeks} 周完整计划
              </h3>
              <p className="text-xs text-[#71717A] max-w-md mx-auto leading-relaxed">
                免费开放第 1 周完整结构化课表与营养计算；升级 Pro 解锁全周期短板/备赛排课、动态调课与一键同步。
              </p>
              <button
                type="button"
                onClick={() => onOpenPro('plan_week_lock')}
                className="btn-primary min-h-[44px] sm:min-h-0 px-5 py-2.5 rounded-[10px] font-medium text-xs touch-manipulation"
              >
                解锁全周期计划
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
              {currentWeekDays.map((day) => (
                <div
                  key={day.date}
                  className="bg-white rounded-[20px] p-4 sm:p-6 flex flex-col justify-between space-y-3.5 sm:space-y-4"
                >
                  <div className="space-y-2.5 sm:space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
                      <span className="num-tabular">
                        {day.date.slice(5)} · {WEEKDAY_LABELS[day.weekday - 1]?.[1]}
                      </span>
                      <div className="flex items-center gap-2 num-tabular">
                        {day.workout && (
                          <span className="text-[#71717A]">
                            {formatDuration(day.workout.duration_seconds)} · NP{' '}
                            {Math.round(day.workout.normalized_power_pct * 100)}%
                          </span>
                        )}
                        <span
                          className={
                            day.dayType === 'quality' || day.dayType === 'long'
                              ? 'text-[#D94E1F] font-medium'
                              : ''
                          }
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

                    <h4 className="text-sm font-semibold text-[#18181B] tracking-tight">{day.title}</h4>
                    <p className="text-xs text-[#71717A] leading-relaxed">{day.purpose}</p>

                    {day.workout && (
                      <button
                        type="button"
                        onClick={() => onSelectWorkout?.(day.workout!, day.date)}
                        className="block w-full pt-1 text-left"
                      >
                        <WorkoutBarChart workout={day.workout} compact height={60} ftp={profile.ftp} />
                      </button>
                    )}

                    <div className="pt-2.5 sm:pt-3 border-t border-[#F2F2EE] text-[11px] space-y-1 text-[#A1A1AA]">
                      <div className="font-medium text-[#52525B] num-tabular">{day.nutrition.icuNoteTitle}</div>
                      <div className="num-tabular">
                        碳水 {day.nutrition.carbLowG}–{day.nutrition.carbHighG}g · 蛋白{' '}
                        {day.nutrition.proteinLowG}–{day.nutrition.proteinHighG}g · 脂肪{' '}
                        {day.nutrition.fatLowG}–{day.nutrition.fatHighG}g
                      </div>
                    </div>
                  </div>

                  {/* Mobile 2-Row Thumb-Safe Footer -> Single Compact Row on Desktop */}
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-2 pt-3 border-t border-[#F2F2EE] text-xs">
                    {day.workout && (
                      <div className="flex items-center gap-2 sm:order-2">
                        <button
                          type="button"
                          onClick={() => onSelectWorkout?.(day.workout!, day.date)}
                          className="btn-surface flex-1 sm:flex-none h-10 sm:h-8 px-4 sm:px-3.5 rounded-[10px] sm:rounded-[9px] font-medium touch-manipulation"
                        >
                          查看 / 导出
                        </button>
                        <button
                          type="button"
                          onClick={() => onEditWorkoutInCustomForm(day.workout!)}
                          className="btn-surface sm:bg-transparent sm:hover:bg-transparent h-10 sm:h-8 px-3.5 sm:px-1.5 rounded-[10px] sm:rounded-none text-[#52525B] sm:text-[#71717A] hover:text-[#18181B] transition-colors touch-manipulation"
                        >
                          微调
                        </button>
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 sm:gap-2.5 flex-wrap sm:order-1">
                      {day.workout && day.stimulusTag !== 'race_day' && (
                        <>
                          <button
                            type="button"
                            disabled={busyDayDate === day.date}
                            onClick={() => void handleDayQuickAction(day.date, 'swap_alt')}
                            className="min-h-[36px] sm:min-h-0 px-2.5 sm:px-0 rounded-lg sm:rounded-none bg-[#F7F7F5] sm:bg-transparent text-[#52525B] sm:text-[#71717A] hover:text-[#18181B] disabled:opacity-40 transition-colors touch-manipulation"
                          >
                            {busyDayDate === day.date ? '调整中…' : '换一节'}
                          </button>
                          {(day.dayType === 'quality' || day.dayType === 'long') && (
                            <button
                              type="button"
                              disabled={busyDayDate === day.date}
                              onClick={() => void handleDayQuickAction(day.date, 'downgrade_recovery')}
                              className="min-h-[36px] sm:min-h-0 px-2.5 sm:px-0 rounded-lg sm:rounded-none bg-[#F7F7F5] sm:bg-transparent text-[#52525B] sm:text-[#71717A] hover:text-[#D94E1F] disabled:opacity-40 transition-colors touch-manipulation"
                            >
                              降阶恢复
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyDayDate === day.date}
                            onClick={() => void handleDayQuickAction(day.date, 'set_rest')}
                            className="min-h-[36px] sm:min-h-0 px-2.5 sm:px-0 rounded-lg sm:rounded-none bg-[#F7F7F5] sm:bg-transparent text-[#71717A] sm:text-[#A1A1AA] hover:text-[#B42318] disabled:opacity-40 transition-colors touch-manipulation"
                          >
                            改休息
                          </button>
                        </>
                      )}
                      {day.dayType === 'rest' && (
                        <button
                          type="button"
                          disabled={busyDayDate === day.date}
                          onClick={() => void handleDayQuickAction(day.date, 'add_easy')}
                          className="min-h-[38px] sm:min-h-0 px-3 sm:px-0 rounded-lg sm:rounded-none bg-[#F7F7F5] sm:bg-transparent text-[#18181B] sm:text-[#71717A] hover:text-[#D94E1F] font-medium sm:font-normal disabled:opacity-40 transition-colors touch-manipulation"
                        >
                          {busyDayDate === day.date ? '调整中…' : '+ 加练轻松有氧'}
                        </button>
                      )}
                      {icuConnected && (
                        <button
                          type="button"
                          onClick={() => setPendingPushDay({ day, kind: 'note' })}
                          className="min-h-[36px] sm:min-h-0 px-2.5 sm:px-0 rounded-lg sm:rounded-none bg-[#F7F7F5] sm:bg-transparent text-[#71717A] hover:text-[#18181B] touch-manipulation"
                        >
                          同步营养 NOTE
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={showApplyDialog && activePlan !== null}
        title="应用训练计划到日历"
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
              日期：<strong className="num-tabular">{pendingPushDay.day.date}</strong> · 课程：
              <strong>{pendingPushDay.day.title}</strong>
            </p>
            <p>
              使用原生 <code className="px-1 py-0.5 rounded bg-[#F1F0EB] text-[#111214]">workout_doc (%ftp)</code>{' '}
              写入 Intervals.icu，自动下发至 Zwift / Garmin / COROS / Wahoo，并在写后聚焦回读校验。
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
