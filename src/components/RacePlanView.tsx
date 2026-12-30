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
  PlanPhase,
  RacePlanInput,
  RaceType,
  TrainingAudit30d,
  TrainingPlan,
  WeeklyFreeFocus,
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

const MODE_OPTIONS: Array<{
  mode: CoachGoalMode;
  title: string;
  subtitle: string;
}> = [
  { mode: 'weekly_free', title: '自由排本周', subtitle: '只排这一周 · 灵活无负担' },
  { mode: 'improvement', title: '短板长期提升', subtitle: '4–8 周 · 定向补齐短板' },
  { mode: 'race', title: '刷赛段 / 备赛', subtitle: '赛段 PR 或比赛 · 推荐 GPX' },
];

const WEEKLY_FREE_FOCUSES: Array<{
  key: WeeklyFreeFocus;
  label: string;
  planName: string;
}> = [
  { key: 'balanced', label: '综合保持', planName: '本周综合自由训练' },
  { key: 'endurance', label: '有氧耐力', planName: '本周稳态有氧训练' },
  { key: 'climbing', label: '爬坡节奏', planName: '本周爬坡专项训练' },
  { key: 'threshold', label: '阈值推进', planName: '本周阈值推进训练' },
  { key: 'recovery', label: '恢复排酸', planName: '本周主动恢复排酸' },
];

const RACE_PRESETS: Array<{
  type: RaceType;
  label: string;
  name: string;
  distanceKm: number;
  elevationM: number;
}> = [
  { type: 'climb', label: '刷爬坡赛段 PR', name: '核心爬坡赛段挑战', distanceKm: 25, elevationM: 950 },
  { type: 'gran_fondo', label: '长距离格兰芬多', name: '格兰芬多耐力赛', distanceKm: 110, elevationM: 1600 },
  { type: 'lake_endurance', label: '平路巡航 / ITT', name: '高速巡航计时赛', distanceKm: 80, elevationM: 380 },
  { type: 'criterium', label: '起伏绕圈拉扯', name: '绕圈起伏变速赛', distanceKm: 48, elevationM: 260 },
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

const IMPROVEMENT_WEEK_OPTIONS = [4, 6, 8] as const;
const FREE_VISIBLE_DIM_KEYS = new Set<HexagonDimensionKey>(['threshold', 'durability']);

const PHASE_TAB_ZH: Record<PlanPhase, string> = {
  Capacity: '基础期',
  Specificity: '强化期',
  Simulation: '模拟期',
  Taper: '减量期',
};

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
      className="w-full h-[76px] block select-none"
      role="img"
      aria-label={`${gpx.routeName} 海拔地形剖面图`}
    >
      <line x1={padX} y1={baseY} x2={width - padX} y2={baseY} stroke="#E5E5E0" strokeWidth={1} />
      <polygon points={areaPoints} fill="rgba(24, 24, 27, 0.06)" />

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

      <polyline
        points={polylinePoints}
        fill="none"
        stroke="#3F3F46"
        strokeWidth={1.35}
        strokeLinejoin="round"
        strokeOpacity={0.65}
      />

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

  const [goalMode, setGoalMode] = useState<CoachGoalMode>(
    activePlan?.input.goalMode || 'weekly_free'
  );
  const [weeklyFocus, setWeeklyFocus] = useState<WeeklyFreeFocus>(
    activePlan?.input.weeklyFocus || 'balanced'
  );
  const [targetLimiter, setTargetLimiter] = useState<HexagonDimensionKey>(
    activePlan?.input.targetLimiter || 'threshold'
  );
  const [durationWeeks, setDurationWeeks] = useState<number>(() => {
    const raw = activePlan?.input.durationWeeks;
    return raw && raw >= 4 && raw <= 8 ? raw : 6;
  });

  const [raceType, setRaceType] = useState<RaceType>(activePlan?.input.raceType || 'climb');
  const [raceName, setRaceName] = useState(
    activePlan?.input.raceName || '本周综合自由训练'
  );
  const [raceDate, setRaceDate] = useState(activePlan?.input.raceDate || defaultFutureDate(42));
  const [distanceKm, setDistanceKm] = useState(activePlan?.input.distanceKm || 35);
  const [elevationM, setElevationM] = useState(activePlan?.input.elevationM || 950);
  const [weeklyHours, setWeeklyHours] = useState(activePlan?.input.weeklyHours || 7.5);
  const [availableDays, setAvailableDays] = useState<number[]>(
    activePlan?.input.availableDays || [2, 4, 6, 7]
  );
  const [strengthDays, setStrengthDays] = useState<number[]>(
    activePlan?.input.strengthDays || []
  );
  const [weekendHardRide, setWeekendHardRide] = useState(
    activePlan?.input.weekendHardRide ?? false
  );
  const [allowBackToBack, setAllowBackToBack] = useState<boolean | undefined>(
    activePlan?.input.allowBackToBack
  );
  const [stimulusEmphasis, setStimulusEmphasis] = useState(
    activePlan?.input.stimulusEmphasis
  );
  const [weekdayOverrides, setWeekdayOverrides] = useState(
    activePlan?.input.weekdayOverrides
  );
  const [coachNotes, setCoachNotes] = useState(activePlan?.input.coachNotes || '');
  const [showManualRaceMeta, setShowManualRaceMeta] = useState(false);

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
  const [auditExpanded, setAuditExpanded] = useState(false);

  const buildWelcomeMsg = (
    audit?: TrainingAudit30d | null,
    mode: CoachGoalMode = goalMode,
    hasGpx = Boolean(gpxProfile)
  ): PlanChatMessage => {
    const w90 = audit?.window90d;
    const ab = audit?.abilityProfile;
    const hp = audit?.habitProfile;
    const hasRides = Boolean(audit && (w90 ? w90.totalRides : audit.totalRides) > 0);
    const habitNote = hp ? `，习惯${hp.habitSummary}` : '';
    const baseLine = hasRides
      ? `已读取你近 90 天训练数据（周均 ${w90 ? w90.avgWeeklyHours : audit!.avgWeeklyHours}h${habitNote}${
          ab ? `，第一短板「${ab.limiter.shortLabel}」` : ''
        }）。`
      : `当前按 FTP ${profile.ftp}W / ${profile.weightKg}kg 为基准。`;

    if (mode === 'weekly_free') {
      return {
        role: 'assistant',
        content: `${baseLine}直接告诉我这周哪几天有空、想骑几小时或想练什么，我帮你把这一周安排妥当。`,
      };
    }
    if (mode === 'improvement') {
      return {
        role: 'assistant',
        content: `${baseLine}选择想重点攻克的短板和 4–8 周周期，或告诉我每周时间限制，我为你做渐进式周期突破。`,
      };
    }
    return {
      role: 'assistant',
      content: hasGpx
        ? `${baseLine}已加载你的 GPX 路书，告诉我这场的参赛目标（冲成绩 PB 还是稳健完赛）和每周时间即可排课。`
        : `${baseLine}想刷某段坡 PR 或准备比赛？推荐先上传该赛段或比赛的 .GPX 路书，我能按真实坡度与爬升耗时为你定制专项课与 1:1 模拟。`,
      recommendGpxUpload: !hasGpx,
    };
  };

  const [chatMessages, setChatMessages] = useState<PlanChatMessage[]>(() => [
    buildWelcomeMsg(null, activePlan?.input.goalMode || 'weekly_free', Boolean(activePlan?.input.gpxProfile)),
  ]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [syncedFromChat, setSyncedFromChat] = useState(false);
  const [hasUnreadCoachAnalysis, setHasUnreadCoachAnalysis] = useState(false);
  const [mobileStudioTab, setMobileStudioTab] = useState<'plan' | 'chat' | 'params'>(() =>
    activePlan ? 'plan' : 'params'
  );
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const analyzedGpxKeyRef = useRef<string | null>(null);

  const [generating, setGenerating] = useState(false);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [selectedWeek, setSelectedWeek] = useState(1);
  const [pendingPushDay, setPendingPushDay] = useState<{
    day: PlanDayItem;
    kind: 'workout' | 'note';
  } | null>(null);
  const [pushing, setPushing] = useState(false);
  const [showApplyDialog, setShowApplyDialog] = useState(false);
  const [pushWeek1ToIcu, setPushWeek1ToIcu] = useState(false);
  const [applyingPlan, setApplyingPlan] = useState(false);
  const [unapplyingPlan, setUnapplyingPlan] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const planPreviewRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const userTouchedScheduleRef = useRef(false);
  const activePlanIdRef = useRef<string | null>(activePlan?.id || null);
  const briefInFlightPlanIdRef = useRef<string | null>(null);
  const pendingGenerateRef = useRef<{
    attemptId: number;
    startedAtMs: number;
    prevPlanId: string | null;
    goalMode: CoachGoalMode;
    raceType: RaceType;
  } | null>(null);
  const recoveringRef = useRef(false);

  useEffect(() => {
    activePlanIdRef.current = activePlan?.id || null;
  }, [activePlan?.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setAuditLoading(true);
    apiClient
      .getTrainingAudit30d()
      .then((res) => {
        if (!active) return;
        setAudit30d(res.audit);
        setChatMessages((prev) =>
          prev.length === 1 && prev[0].role === 'assistant'
            ? [buildWelcomeMsg(res.audit, goalMode, Boolean(gpxProfile))]
            : prev
        );
        const hp = res.audit.habitProfile;
        const baseHours = hp?.typicalWeeklyHours ?? res.audit.window90d?.avgWeeklyHours ?? res.audit.avgWeeklyHours;
        if (!activePlan && !userTouchedScheduleRef.current) {
          if (baseHours >= 3) {
            const suggested = Math.min(22, Math.max(4, Math.round(baseHours * 2) / 2));
            setWeeklyHours(suggested);
          }
          if (hp && hp.inferredAvailableDays.length >= 2) {
            setAvailableDays(hp.inferredAvailableDays);
          }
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

  // Refresh untouched single-message welcome bubble when user switches mode tabs
  useEffect(() => {
    setChatMessages((prev) =>
      prev.length === 1 && prev[0].role === 'assistant'
        ? [buildWelcomeMsg(audit30d, goalMode, Boolean(gpxProfile))]
        : prev
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goalMode, Boolean(gpxProfile)]);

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

  const switchMode = (nextMode: CoachGoalMode) => {
    setGoalMode(nextMode);
    if (nextMode === 'weekly_free') {
      const meta = WEEKLY_FREE_FOCUSES.find((f) => f.key === weeklyFocus);
      setRaceName(meta?.planName || '本周综合自由训练');
    } else if (nextMode === 'improvement') {
      const lim = audit30d?.abilityProfile?.limiter.key || targetLimiter;
      const clampedW = durationWeeks >= 4 && durationWeeks <= 8 ? durationWeeks : 6;
      setTargetLimiter(lim);
      setDurationWeeks(clampedW);
      const meta = LIMITER_OPTIONS.find((o) => o.key === lim);
      if (meta) setRaceName(`${meta.short} ${clampedW} 周定向突破`);
    } else if (nextMode === 'race') {
      if (gpxProfile) {
        setRaceName(gpxProfile.routeName);
      } else if (raceName.startsWith('本周') || raceName.includes('定向突破')) {
        const preset = RACE_PRESETS.find((p) => p.type === raceType) || RACE_PRESETS[0];
        setRaceName(preset.name);
      }
    }
  };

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
    const clamped = weeks >= 4 && weeks <= 8 ? weeks : 6;
    setGoalMode('improvement');
    setTargetLimiter(limKey);
    setDurationWeeks(clamped);
    const meta = LIMITER_OPTIONS.find((o) => o.key === limKey);
    if (meta) {
      setRaceName(`${meta.short} ${clamped} 周定向突破`);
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
      text: `已带入第一短板「${meta?.short || coachPreset.limiter}」（${weeks} 周提升），可直接点击生成`,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coachPreset?.nonce]);

  const handleGpxFile = async (file: File | undefined | null) => {
    if (!file) return;
    setGpxError(null);
    if (file.size > 18 * 1024 * 1024) {
      setGpxError('GPX 文件超过 18MB，请上传单场赛事或赛段 GPX');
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
      setShowManualRaceMeta(false);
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
        text: `已解析路书「${parsed.routeName}」（${parsed.distanceKm} km / ↗${parsed.elevationGainM} m），AI 教练正在解读坡段与备赛策略`,
      });
      const gpxKey = `${parsed.routeName}_${parsed.distanceKm}_${parsed.elevationGainM}`;
      analyzedGpxKeyRef.current = gpxKey;
      void handleSendChat(
        `请帮我分析刚上传的「${parsed.routeName}」GPX 路书地形，结合我近 90 天能力评估重点并确认策略`,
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
    if (goalMode === 'weekly_free') {
      return [
        {
          label: '排好这周（周二四晚 + 周末长骑）',
          prompt: '帮我安排这一周的课：周二周四晚上各 1 小时以内，周日可以骑 2.5 小时，综合保持状态',
        },
        {
          label: '这周有点累，排一周恢复有氧',
          prompt: '这周工作比较忙身体偏累，只排这一周，以轻松恢复排酸和稳态有氧为主',
        },
        {
          label: '这周想专注练爬坡',
          prompt: '只排这一周课表，想重点练 2 次低踏频爬坡甜区/阈值 + 周末有氧耐力',
        },
      ];
    }
    if (goalMode === 'improvement') {
      return [
        {
          label: `6 周突破第一短板（${limShort}）`,
          prompt: `结合我近 90 天训练量，帮我排一份 6 周「${limShort}」定向提升计划，工作日单次不超过 60 分钟`,
        },
        {
          label: '4 周紧凑拉高 FTP 阈值',
          prompt: '我想用 4 周紧凑提升 FTP 乳酸阈值，每周能骑 4 天约 7 小时',
        },
        {
          label: '8 周长距离有氧抗衰减',
          prompt: '排一份 8 周长期主义有氧抗衰减提升方案，稳步把后程不掉瓦能力练扎实',
        },
      ];
    }
    if (gpxProfile) {
      return [
        {
          label: '解读已上传 GPX 关键坡段',
          prompt: `结合「${gpxProfile.routeName}」GPX 坡段与我近 90 天能力，分析配速风险并给出备赛建议`,
        },
        {
          label: '冲 PB 策略排课',
          prompt: '这场我想冲个人 PB 成绩，工作日单次 ≤60 分钟，周末可长骑，帮我出课程概括',
        },
      ];
    }
    return [
      {
        label: '想刷本地爬坡赛段 PR',
        prompt: '我想在 4 周内刷一段 12km 爬升 750m 的爬坡赛段 PR，该怎么安排训练？',
      },
      {
        label: '备战百公里格兰芬多',
        prompt: '6 周后有一场 100km 爬升 1500m 的格兰芬多比赛，周六固定有车队团练',
      },
    ];
  }, [audit30d, goalMode, gpxProfile]);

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
    const targetMode = opts?.overrideInput?.goalMode || goalMode;
    const baseHistory = opts?.resetHistory
      ? [buildWelcomeMsg(audit30d, targetMode, Boolean(opts?.overrideInput?.gpxProfile ?? gpxProfile))]
      : chatMessages;
    const nextHistory: PlanChatMessage[] = [...baseHistory, { role: 'user', content: text }];
    const effectiveInput: Partial<RacePlanInput> = {
      goalMode,
      weeklyFocus,
      targetLimiter,
      durationWeeks: goalMode === 'weekly_free' ? 1 : durationWeeks,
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
      if (p.goalMode) {
        setGoalMode(p.goalMode);
        patched = true;
      }
      if (p.weeklyFocus) {
        setWeeklyFocus(p.weeklyFocus);
        patched = true;
      }
      if (p.targetLimiter) {
        setTargetLimiter(p.targetLimiter);
        patched = true;
      }
      if (typeof p.durationWeeks === 'number' && p.durationWeeks >= 4 && p.durationWeeks <= 8) {
        setDurationWeeks(p.durationWeeks);
        patched = true;
      }
      if (p.raceName) {
        setRaceName(p.raceName);
        patched = true;
      }
      if (p.raceDate) {
        setRaceDate(p.raceDate);
        patched = true;
      }
      if (p.raceType) {
        setRaceType(p.raceType);
        patched = true;
      }
      if (typeof p.distanceKm === 'number') {
        setDistanceKm(p.distanceKm);
        patched = true;
      }
      if (typeof p.elevationM === 'number') {
        setElevationM(p.elevationM);
        patched = true;
      }
      if (typeof p.weeklyHours === 'number') {
        setWeeklyHours(p.weeklyHours);
        patched = true;
      }
      if (Array.isArray(p.availableDays) && p.availableDays.length >= 2) {
        setAvailableDays(p.availableDays);
        patched = true;
      }
      if (Array.isArray(p.strengthDays)) {
        setStrengthDays(p.strengthDays);
        patched = true;
      }
      if (typeof p.weekendHardRide === 'boolean') {
        setWeekendHardRide(p.weekendHardRide);
        patched = true;
      }
      if (typeof p.allowBackToBack === 'boolean') {
        setAllowBackToBack(p.allowBackToBack);
        patched = true;
      }
      if (p.stimulusEmphasis) {
        setStimulusEmphasis(p.stimulusEmphasis);
        patched = true;
      }
      if (p.weekdayOverrides !== undefined) {
        setWeekdayOverrides(p.weekdayOverrides);
        patched = true;
      }
      if (p.gpxProfile === null) {
        setGpxProfile(null);
        patched = true;
      }
      if (p.coachNotes) {
        setCoachNotes(p.coachNotes);
        patched = true;
      }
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
          recommendGpxUpload: Boolean(res.recommendGpxUpload),
        },
      ]);
    } catch (e: any) {
      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `连接教练服务出现波动（${e.message}），可直接按右侧设置一键生成。`,
        },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  const fetchBriefForPlan = async (planId: string, force = false) => {
    if (!planId) return;
    if (!force && briefInFlightPlanIdRef.current === planId) return;
    briefInFlightPlanIdRef.current = planId;
    setBriefLoading(true);
    setBriefError(null);
    try {
      const res = await apiClient.generatePlanBrief(planId, force);
      if (!mountedRef.current) return;
      if (res.plan && !res.stale && (!activePlanIdRef.current || activePlanIdRef.current === res.plan.id)) {
        onPlanUpdated(res.plan);
      }
    } catch {
      if (mountedRef.current && activePlanIdRef.current === planId) {
        setBriefError('教练策略总评暂未加载完成，可稍后重试');
      }
    } finally {
      if (briefInFlightPlanIdRef.current === planId) {
        briefInFlightPlanIdRef.current = null;
      }
      if (mountedRef.current) {
        setBriefLoading(false);
      }
    }
  };

  const tryRecoverPendingPlan = async (attemptId?: number): Promise<boolean> => {
    const pending = pendingGenerateRef.current;
    if (!pending) return false;
    if (attemptId !== undefined && pending.attemptId !== attemptId) return false;
    if (recoveringRef.current) return false;
    recoveringRef.current = true;
    try {
      const env = await apiClient.getState();
      const latest = env.authenticated ? env.state?.activePlan : null;
      if (!latest) return false;
      const createdMs = Date.parse(latest.createdAt || '');
      const isFresh =
        latest.id !== pending.prevPlanId ||
        (Number.isFinite(createdMs) && createdMs >= pending.startedAtMs - 5000);
      if (!isFresh) return false;
      if (pendingGenerateRef.current?.attemptId !== pending.attemptId) return false;
      pendingGenerateRef.current = null;
      if (!mountedRef.current) return true;
      activePlanIdRef.current = latest.id;
      analytics.track('plan_generate', {
        goalMode: pending.goalMode,
        raceType: pending.raceType,
        totalWeeks: latest.totalWeeks,
        ok: true,
        recovered: true,
      });
      onPlanUpdated(latest);
      setSelectedWeek(1);
      setMobileStudioTab('plan');
      setGenerating(false);
      setToast({
        type: 'ok',
        text: `已恢复刚才生成的 ${latest.totalWeeks} 周计划预览 · 请审阅后点击「应用到训练日历」`,
      });
      if (!latest.aiCoachBrief) {
        void fetchBriefForPlan(latest.id);
      }
      return true;
    } catch {
      return false;
    } finally {
      recoveringRef.current = false;
    }
  };

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && pendingGenerateRef.current) {
        void tryRecoverPendingPlan();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isTransientDisconnectError = (err: unknown): boolean => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const name = String((err as any)?.name || '');
    const msg = String((err as any)?.message || err || '');
    return (
      name === 'AbortError' ||
      name === 'TypeError' ||
      /failed to fetch|load failed|network|abort|timeout|fetch|socket/i.test(msg)
    );
  };

  const handleGenerate = async () => {
    const attemptId = Date.now() + Math.floor(Math.random() * 1000);
    const pendingMeta = {
      attemptId,
      startedAtMs: Date.now(),
      prevPlanId: activePlan?.id || null,
      goalMode,
      raceType,
    };
    pendingGenerateRef.current = pendingMeta;
    setGenerating(true);
    setBriefError(null);
    setToast(null);
    try {
      const effectiveRaceDate =
        goalMode === 'weekly_free'
          ? defaultFutureDate(6)
          : goalMode === 'improvement'
            ? defaultFutureDate(durationWeeks * 7 - 1)
            : raceDate;

      const resolvedName =
        goalMode === 'weekly_free'
          ? WEEKLY_FREE_FOCUSES.find((f) => f.key === weeklyFocus)?.planName || '本周自由训练安排'
          : raceName.trim() ||
            (goalMode === 'improvement'
              ? `${LIMITER_OPTIONS.find((l) => l.key === targetLimiter)?.short || '能力'} ${durationWeeks} 周提升`
              : '目标赛段 / 赛事计划');

      const input: RacePlanInput = {
        goalMode,
        weeklyFocus: goalMode === 'weekly_free' ? weeklyFocus : undefined,
        targetLimiter:
          goalMode === 'improvement' ? targetLimiter : audit30d?.abilityProfile?.limiter.key,
        durationWeeks:
          goalMode === 'weekly_free'
            ? 1
            : goalMode === 'improvement'
              ? durationWeeks
              : undefined,
        raceName: resolvedName,
        raceDate: effectiveRaceDate,
        raceType,
        distanceKm: Number(distanceKm) || 50,
        elevationM: Number(elevationM) || 500,
        weeklyHours: Number(weeklyHours) || 7.5,
        availableDays: availableDays.length >= 2 ? availableDays : [2, 4, 6, 7],
        strengthDays,
        weekendHardRide,
        allowBackToBack,
        stimulusEmphasis,
        weekdayOverrides,
        weightKg: profile.weightKg,
        ftp: profile.ftp,
        coachNotes: coachNotes.trim() || undefined,
        gpxProfile: goalMode === 'race' ? gpxProfile : null,
      };
      // Phase 1: fast deterministic schedule generation (<1s); Phase 2 fetches AI coach brief async
      const res = await apiClient.generatePlan(input, false);
      if (pendingGenerateRef.current?.attemptId !== attemptId) return;
      pendingGenerateRef.current = null;
      activePlanIdRef.current = res.plan.id;
      analytics.track('plan_generate', {
        goalMode: input.goalMode,
        weeklyFocus: input.weeklyFocus,
        targetLimiter: input.targetLimiter,
        hasGpx: Boolean(input.gpxProfile),
        raceType: input.raceType,
        distanceKm: input.distanceKm,
        elevationM: input.elevationM,
        weeklyHours: input.weeklyHours,
        dayCount: input.availableDays.length,
        weekendHardRide: input.weekendHardRide,
        totalWeeks: res.plan.totalWeeks,
        twoPhase: true,
        ok: true,
      });
      onPlanUpdated(res.plan);
      setSelectedWeek(1);
      setMobileStudioTab('plan');
      setGenerating(false);
      setToast({
        type: 'ok',
        text:
          res.plan.totalWeeks === 1
            ? '已排好本周 7 天课表 · 审阅后点击「应用到训练日历」即可生效'
            : `已生成 ${res.plan.totalWeeks} 周计划预览 · 审阅后点击「应用到训练日历」即可生效`,
      });
      window.setTimeout(() => {
        if (window.innerWidth >= 1024) {
          planPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }, 90);
      if (!res.plan.aiCoachBrief) {
        void fetchBriefForPlan(res.plan.id);
      }
    } catch (e: any) {
      if (pendingGenerateRef.current?.attemptId !== attemptId) return;
      if (isTransientDisconnectError(e)) {
        const recoveredNow = await tryRecoverPendingPlan(attemptId);
        if (recoveredNow) return;
        if (document.visibilityState === 'hidden') {
          // Wait for visibilitychange to visible before recovering or surfacing failure
          return;
        }
        await new Promise((r) => window.setTimeout(r, 700));
        if (pendingGenerateRef.current?.attemptId !== attemptId) return;
        const recoveredRetry = await tryRecoverPendingPlan(attemptId);
        if (recoveredRetry) return;
      }
      pendingGenerateRef.current = null;
      analytics.track('plan_generate', {
        goalMode,
        raceType,
        ok: false,
        reason: analytics.classifyError(e),
      });
      setToast({ type: 'err', text: e?.message || '生成计划失败，请稍后重试' });
      setGenerating(false);
    }
  };

  const handleApplyReplacement = async () => {
    try {
      const res = await apiClient.applyPlanReplacement();
      analytics.track('plan_apply_replacement', { ok: true });
      onPlanUpdated(res.plan);
      setToast({ type: 'ok', text: '已应用动态调课：目标质量课已替换为轻松有氧恢复' });
    } catch (e: any) {
      analytics.track('plan_apply_replacement', { ok: false });
      setToast({ type: 'err', text: e.message });
    }
  };

  const handleDismissReplacement = async () => {
    try {
      const res = await apiClient.dismissPlanReplacement();
      analytics.track('plan_dismiss_replacement', { ok: true });
      onPlanUpdated(res.plan);
    } catch (e: any) {
      setToast({ type: 'err', text: e?.message || '关闭建议失败' });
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
        text: '已从训练日历撤回该方案，可随时继续调整或重新应用',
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
      activePlanIdRef.current = res.plan.id;
      if (res.plan.input) {
        setWeeklyHours(res.plan.input.weeklyHours);
        if (Array.isArray(res.plan.input.availableDays) && res.plan.input.availableDays.length >= 2) {
          setAvailableDays(res.plan.input.availableDays);
        }
        if (Array.isArray(res.plan.input.strengthDays)) {
          setStrengthDays(res.plan.input.strengthDays);
        }
        setWeekendHardRide(Boolean(res.plan.input.weekendHardRide));
        setAllowBackToBack(res.plan.input.allowBackToBack);
        setStimulusEmphasis(res.plan.input.stimulusEmphasis);
        setWeekdayOverrides(res.plan.input.weekdayOverrides);
        setCoachNotes(res.plan.input.coachNotes || '');
      }
      if (selectedWeek > res.plan.totalWeeks) {
        setSelectedWeek(res.plan.totalWeeks);
      }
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
        const res = await apiClient.syncWorkoutToIcu(
          pendingPushDay.day.workout,
          pendingPushDay.day.date,
          true
        );
        analytics.track('plan_workout_sync_icu', {
          kind: 'workout',
          date: pendingPushDay.day.date,
          ok: true,
        });
        setToast({
          type: 'ok',
          text: `已推送原生 %FTP 课表至 ICU (${pendingPushDay.day.date}) · ${
            res.verification?.allStepsUsePctFtp ? '%FTP 回读通过' : '已提交'
          }`,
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
          text: `已写入独立营养 NOTE (${pendingPushDay.day.date}) · ${
            res.workoutsUnchanged ? '当日 WORKOUT 零修改' : '请核对日历'
          }`,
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
  const isSingleWeekPlan = activePlan?.totalWeeks === 1;

  const w90 = audit30d?.window90d;
  const ab = audit30d?.abilityProfile;
  const hp = audit30d?.habitProfile;
  const has90dRides = Boolean(w90 ? w90.totalRides > 0 : audit30d && audit30d.totalRides > 0);
  const trendBuckets = w90?.monthlyBuckets || audit30d?.weeklyBuckets || [];

  const moreOptionsSummary = useMemo(() => {
    const parts: string[] = [];
    if (strengthDays.length > 0) {
      parts.push(
        `力量 ${strengthDays.map((d) => WEEKDAY_LABELS[d - 1]?.[2]).join('/')}`
      );
    }
    if (weekendHardRide) parts.push('周末团练替换');
    if (coachNotes.trim()) parts.push('含备忘');
    return parts.join(' · ');
  }, [strengthDays, weekendHardRide, coachNotes]);

  const revisionQuickChips = useMemo(() => {
    if (!activePlan) return [];
    if (activePlan.totalWeeks === 1) {
      return [
        '周中单次压缩到 60 分钟以内',
        '整体强度降一档，偏恢复排酸',
        '把周三改成完全休息日',
      ];
    }
    return [
      '周中工作日压缩到 60 分钟以内',
      `第 ${selectedWeek} 周强度降一档，偏恢复`,
      '每周三排长骑，联动重排全周',
      ...(activePlan.input.gpxProfile ? ['排入一节 GPX 1:1 全程赛道模拟课'] : []),
    ];
  }, [activePlan, selectedWeek]);

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Hidden GPX input usable from both Chat and Race/Segment panel */}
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

      {/* Quiet Header + 1-Line 90-Day Baseline Context Strip */}
      <section className="space-y-3">
        {!embedded && (
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h1 className="font-editorial text-xl sm:text-2xl font-bold text-[#18181B]">AI 教练</h1>
            {!isPro && (
              <button
                type="button"
                onClick={() => onOpenPro('plan_header')}
                className="btn-surface px-3 py-1.5 rounded-lg text-xs font-medium"
              >
                第 1 周免费 · <span className="text-[#D94E1F]">Pro 解锁多周周期</span>
              </button>
            )}
          </div>
        )}

        {/* Calm Single-Row 90-Day Baseline Strip (expands only on demand) */}
        <div className="px-4 py-3 rounded-[16px] bg-white text-xs">
          {auditLoading && !audit30d ? (
            <span className="text-[11.5px] text-[#8C9099]">正在读取近 90 天骑行底盘…</span>
          ) : has90dRides && audit30d ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0 flex-wrap text-[12px] text-[#52525B] num-tabular">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                  <span>
                    近 90 天 <strong className="text-[#18181B]">{w90 ? w90.totalRides : audit30d.totalRides}</strong> 场
                  </span>
                  <span className="text-[#D4D4D8]">·</span>
                  <span>
                    周均 <strong className="text-[#18181B]">{w90 ? w90.avgWeeklyHours : audit30d.avgWeeklyHours}h</strong>
                  </span>
                  {hp && (
                    <>
                      <span className="text-[#D4D4D8]">·</span>
                      <span>
                        偏好 <strong className="text-[#18181B]">{hp.habitSummary}</strong>
                      </span>
                    </>
                  )}
                  {ab && (
                    <>
                      <span className="text-[#D4D4D8] hidden sm:inline">·</span>
                      <span className="hidden sm:inline">
                        画像 <strong className="text-[#18181B]">{ab.riderType}</strong>
                      </span>
                      <span className="text-[#D4D4D8]">·</span>
                      <span>
                        短板 <strong className="text-[#D94E1F]">{ab.limiter.shortLabel}</strong>
                      </span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setAuditExpanded((v) => !v)}
                  className="text-[11px] text-[#A1A1AA] hover:text-[#18181B] shrink-0 py-0.5 touch-manipulation"
                >
                  {auditExpanded ? '收起 ▴' : '详情 ▾'}
                </button>
              </div>

              {auditExpanded && (
                <div className="pt-2.5 border-t border-[#F2F2EE] space-y-2 text-[11.5px] text-[#71717A] num-tabular">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span>状态：{audit30d.statusTag}</span>
                      <span>周均 {w90 ? w90.avgWeeklyTss : audit30d.avgWeeklyTss} TSS</span>
                      <span>最长单次 {w90 ? w90.longestRideMin : audit30d.longestRideMin}m</span>
                      {ab?.estimatedFtp && <span>估算 eFTP {ab.estimatedFtp}W</span>}
                      {ab && (
                        <span>
                          优势：{ab.strength.shortLabel}
                          {isPro || FREE_VISIBLE_DIM_KEYS.has(ab.strength.key)
                            ? ` (Top ${Math.max(1, Math.round(100 - ab.strength.percentile))}%)`
                            : ''}
                        </span>
                      )}
                    </div>
                    {trendBuckets.length > 0 && (
                      <div className="flex items-center gap-3 shrink-0">
                        {trendBuckets.map((bk) => (
                          <span key={bk.label} className="text-[11px]">
                            {bk.label} <strong className="text-[#18181B]">{bk.hours}h</strong>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {hp && (
                    <div className="flex items-center gap-2 flex-wrap text-[11px] text-[#52525B] pt-1.5 border-t border-[#F7F7F5]">
                      <span className="text-[#8C9099]">90天作息画像（{hp.archetypeLabel}）：</span>
                      {WEEKDAY_LABELS.map(([wdNum, wdFull]) => {
                        const typMin = hp.perWeekdayTypicalMin[wdNum] || 0;
                        if (typMin <= 0) return null;
                        const isCore = hp.inferredAvailableDays.includes(wdNum);
                        return (
                          <span
                            key={wdNum}
                            className={`px-2 py-0.5 rounded-md ${
                              isCore ? 'bg-[#F7F7F5] text-[#18181B] font-medium' : 'text-[#A1A1AA]'
                            }`}
                          >
                            {wdFull} ~{typMin >= 120 ? `${(typMin / 60).toFixed(1)}h` : `${typMin}m`}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#8C9099]">
              <span>当前按基准 FTP {profile.ftp}W 排课，连接码表/平台后可自动识别个人短板</span>
              <button type="button" onClick={onGoConnect} className="text-[#D94E1F] font-medium shrink-0">
                去同步 →
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Primary 3-Mode Intent Bar: 1) Weekly Free, 2) 4-8w Limiter Improvement, 3) Segment PR / Race */}
      <section className="bg-white rounded-[18px] p-1.5">
        <div className="grid grid-cols-3 gap-1">
          {MODE_OPTIONS.map((item) => {
            const active = goalMode === item.mode;
            return (
              <button
                key={item.mode}
                type="button"
                onClick={() => switchMode(item.mode)}
                className={`min-h-[48px] sm:min-h-[52px] px-2.5 sm:px-4 py-2 rounded-[13px] text-left transition-all touch-manipulation flex flex-col justify-center ${
                  active
                    ? 'bg-[#F5F5F2] text-[#18181B]'
                    : 'text-[#71717A] hover:text-[#18181B] hover:bg-[#FAF9F6]'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      active ? 'bg-[#D94E1F]' : 'bg-transparent'
                    }`}
                  />
                  <span className="text-xs sm:text-[13px] font-semibold truncate">{item.title}</span>
                </div>
                <span className="hidden sm:block text-[11px] text-[#A1A1AA] pl-3 mt-0.5 truncate">
                  {item.subtitle}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Mobile View Switcher (Plan vs Setup vs Chat) */}
      <div
        className={`segmented-track grid ${activePlan ? 'grid-cols-3' : 'grid-cols-2'} p-1 rounded-xl gap-1 lg:hidden`}
      >
        {activePlan && (
          <button
            type="button"
            onClick={() => setMobileStudioTab('plan')}
            className={`min-h-[38px] px-2 rounded-[9px] text-xs font-medium flex items-center justify-center gap-1 touch-manipulation ${
              mobileStudioTab === 'plan' ? 'segmented-btn-active' : 'text-[#5E626B]'
            }`}
          >
            <span>当前课表</span>
            {!isPlanApplied && <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />}
          </button>
        )}
        <button
          type="button"
          onClick={() => setMobileStudioTab('params')}
          className={`min-h-[38px] px-2 rounded-[9px] text-xs font-medium flex items-center justify-center gap-1 touch-manipulation ${
            mobileStudioTab === 'params' ? 'segmented-btn-active' : 'text-[#5E626B]'
          }`}
        >
          <span>排课设置</span>
          {syncedFromChat && mobileStudioTab !== 'params' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setMobileStudioTab('chat');
            setHasUnreadCoachAnalysis(false);
          }}
          className={`min-h-[38px] px-2 rounded-[9px] text-xs font-medium flex items-center justify-center gap-1 touch-manipulation ${
            mobileStudioTab === 'chat' ? 'segmented-btn-active' : 'text-[#5E626B]'
          }`}
        >
          <span>和教练聊</span>
          {hasUnreadCoachAnalysis && mobileStudioTab !== 'chat' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
          )}
        </button>
      </div>

      {toast && (
        <div
          className={`px-4 py-2.5 rounded-2xl text-xs flex items-center justify-between gap-2.5 ${
            toast.type === 'ok' ? 'bg-white text-[#18181B]' : 'bg-[#FEF2F0] text-[#B42318]'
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

      {/* Quiet 2-Column Studio: Conversational Coach + Minimal Mode-Specific Controls */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: Calm Conversational Coach */}
        <div
          className={`lg:col-span-7 bg-white rounded-[20px] p-4 sm:p-6 flex-col justify-between gap-3.5 ${
            mobileStudioTab === 'chat' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#F2F2EE]">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold text-[#18181B]">和 AI 教练沟通</h2>
              <span className="text-[11px] text-[#A1A1AA] truncate hidden sm:inline">
                用自然语言说想法，参数自动同步
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {(goalMode === 'race' || Boolean(gpxProfile)) && (
                <label
                  htmlFor={gpxInputId}
                  className="inline-flex items-center min-h-[30px] px-2.5 rounded-lg bg-[#F5F5F2] hover:bg-[#EAEAE4] text-[11px] font-medium text-[#18181B] cursor-pointer touch-manipulation"
                >
                  {gpxProfile ? '更换 GPX' : '+ 传 GPX'}
                </label>
              )}
              {chatMessages.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    analyzedGpxKeyRef.current = null;
                    setChatMessages([buildWelcomeMsg(audit30d, goalMode, Boolean(gpxProfile))]);
                    setSyncedFromChat(false);
                  }}
                  className="min-h-[30px] px-1.5 text-xs text-[#A1A1AA] hover:text-[#18181B] touch-manipulation"
                >
                  清空
                </button>
              )}
            </div>
          </div>

          {/* Messages */}
          <div
            ref={chatScrollRef}
            className="flex-1 min-h-[210px] max-h-[48dvh] sm:max-h-[340px] overflow-y-auto overscroll-contain space-y-3 pr-0.5"
          >
            {chatMessages.map((m, idx) => {
              const isUser = m.role === 'user';
              const isLatestAssistant = !isUser && idx === chatMessages.length - 1;
              return (
                <div key={idx} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-2`}>
                  <div
                    className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-line ${
                      isUser
                        ? 'bg-[#EAEAE4] text-[#18181B] rounded-br-sm'
                        : 'bg-[#F7F7F5] text-[#3F3F46] rounded-bl-sm'
                    }`}
                  >
                    {m.content}
                  </div>

                  {!isUser && m.patchSummary && m.patchSummary.length > 0 && (
                    <div className="pl-1 text-[11px] text-[#71717A]">
                      已同步：{m.patchSummary.join(' · ')}
                    </div>
                  )}

                  {/* Proactive GPX upload prompt ONLY when brushing segments / race prepping without GPX */}
                  {isLatestAssistant && m.recommendGpxUpload && !gpxProfile && (
                    <div className="pl-0.5">
                      <label
                        htmlFor={gpxInputId}
                        className="btn-surface inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium text-[#D94E1F] cursor-pointer touch-manipulation"
                      >
                        <span>+ 上传赛段 / 比赛 .GPX 丰富上下文</span>
                      </label>
                    </div>
                  )}

                  {isLatestAssistant &&
                    m.suggestedReplies &&
                    m.suggestedReplies.length > 0 &&
                    !chatBusy && (
                      <div className="flex flex-col sm:flex-row sm:flex-wrap gap-1.5 pl-0.5 max-w-[96%]">
                        {m.suggestedReplies.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => void handleSendChat(opt)}
                            className="chip-selectable min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs text-left leading-snug touch-manipulation"
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    )}

                  {isLatestAssistant && m.readyToGenerate && (
                    <div className="pl-0.5">
                      <button
                        type="button"
                        disabled={generating}
                        onClick={handleGenerate}
                        className="btn-surface min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold text-[#D94E1F] disabled:opacity-50 touch-manipulation"
                      >
                        {generating
                          ? '正在排课…'
                          : goalMode === 'weekly_free'
                            ? '按此生成本周课表 →'
                            : '确认方向，生成课表 →'}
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
                  <span>教练正在思考…</span>
                </div>
              </div>
            )}
          </div>

          {chatMessages.length === 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              {chatStarters.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  disabled={chatBusy}
                  onClick={() => void handleSendChat(s.prompt)}
                  className="chip-selectable min-h-[34px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs shrink-0 touch-manipulation"
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendChat();
            }}
            className="flex gap-2 pt-2.5 border-t border-[#F2F2EE]"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={
                goalMode === 'weekly_free'
                  ? '如：这周二四六能骑，共 5 小时，想练爬坡…'
                  : goalMode === 'improvement'
                    ? '如：想用 6 周补强阈值，周中最多 1 小时…'
                    : '如：下月去刷妙峰山 PR / 准备百公里比赛…'
              }
              className="field flex-1 min-w-0 h-10 sm:h-9 px-3.5 rounded-[10px] text-[16px] sm:text-xs"
            />
            <button
              type="submit"
              disabled={chatBusy || !chatInput.trim()}
              className="btn-surface h-10 sm:h-9 px-4 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-40 touch-manipulation"
            >
              发送
            </button>
          </form>
        </div>

        {/* Right: Minimal Mode-Tailored Setup Sheet (Only 1 Primary CTA!) */}
        <div
          className={`lg:col-span-5 bg-white rounded-[20px] p-4 sm:p-6 flex-col justify-between gap-4 ${
            mobileStudioTab === 'params' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#F2F2EE]">
              <h2 className="text-sm font-semibold text-[#18181B]">
                {goalMode === 'weekly_free'
                  ? '本周自由排课'
                  : goalMode === 'improvement'
                    ? '短板长期提升 (4–8周)'
                    : '刷赛段 / 赛事备赛'}
              </h2>
              {syncedFromChat && (
                <span className="text-[11px] text-[#D94E1F] font-medium">已随对话同步</span>
              )}
            </div>

            {/* MODE 1: Weekly Free (Just arrange THIS week cleanly) */}
            {goalMode === 'weekly_free' && (
              <div className="space-y-3.5">
                <div>
                  <span className="block text-[11px] text-[#A1A1AA] mb-1.5">本周训练基调</span>
                  <div className="flex flex-wrap gap-1.5">
                    {WEEKLY_FREE_FOCUSES.map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => {
                          setWeeklyFocus(f.key);
                          setRaceName(f.planName);
                        }}
                        className={`min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs touch-manipulation ${
                          weeklyFocus === f.key ? 'chip-selected' : 'chip-selectable'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">本周预计可练总时长 (h)</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={2}
                    max={25}
                    step={0.5}
                    value={weeklyHours}
                    onChange={(e) => {
                      userTouchedScheduleRef.current = true;
                      setWeeklyHours(Number(e.target.value));
                    }}
                    className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                  />
                </div>
              </div>
            )}

            {/* MODE 2: Long-term Limiter Improvement (4–8 Weeks) */}
            {goalMode === 'improvement' && (
              <div className="space-y-3.5">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] text-[#A1A1AA]">选择突破维度</span>
                    {ab?.limiter && (
                      <span className="text-[10.5px] text-[#D94E1F]">
                        诊断短板：{ab.limiter.shortLabel}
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
                          className={`min-h-[38px] sm:min-h-0 px-3 py-2 rounded-[10px] text-xs flex items-center justify-between gap-1 touch-manipulation ${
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
                    <span className="block text-[11px] text-[#A1A1AA] mb-1">周期长度</span>
                    <div className="grid grid-cols-3 gap-1">
                      {IMPROVEMENT_WEEK_OPTIONS.map((wk) => (
                        <button
                          key={wk}
                          type="button"
                          onClick={() => selectImprovementLimiter(targetLimiter, wk)}
                          className={`h-10 sm:h-9 rounded-[9px] text-xs num-tabular touch-manipulation ${
                            durationWeeks === wk ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          {wk}周
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">每周时长 (h)</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={3}
                      max={25}
                      step={0.5}
                      value={weeklyHours}
                      onChange={(e) => {
                        userTouchedScheduleRef.current = true;
                        setWeeklyHours(Number(e.target.value));
                      }}
                      className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* MODE 3: Segment PR / Race Plan (Proactively recommends GPX upload!) */}
            {goalMode === 'race' && (
              <div className="space-y-3.5">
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
                        <div className="flex items-center gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                          <span className="text-xs font-semibold text-[#18181B]">
                            推荐上传赛段 / 比赛 .GPX
                          </span>
                        </div>
                        <p className="text-[11px] text-[#71717A] leading-snug">
                          自动识别坡度、预计耗时与低踏频需求，生成 1:1 模拟与针对性课表
                        </p>
                      </div>
                      <label
                        htmlFor={gpxInputId}
                        className="btn-surface min-h-[38px] sm:min-h-0 sm:h-8.5 px-3 rounded-[9px] text-xs font-medium inline-flex items-center shrink-0 cursor-pointer bg-white hover:bg-[#EFEFED] touch-manipulation"
                      >
                        上传 GPX
                      </label>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <strong className="text-xs text-[#18181B] font-semibold block truncate">
                            {gpxProfile.routeName}
                          </strong>
                          <div className="text-[11px] text-[#52525B] num-tabular mt-0.5">
                            {gpxProfile.distanceKm} km · ↗{gpxProfile.elevationGainM} m · 预计{' '}
                            <strong className="text-[#18181B]">
                              {formatHm(gpxProfile.estimatedFinishMin)}
                            </strong>
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setShowManualRaceMeta((v) => !v)}
                            className="text-[#71717A] hover:text-[#18181B]"
                          >
                            {showManualRaceMeta ? '收起' : '参数'}
                          </button>
                          <label
                            htmlFor={gpxInputId}
                            className="text-[#71717A] hover:text-[#18181B] cursor-pointer"
                          >
                            更换
                          </label>
                          <button
                            type="button"
                            onClick={clearGpxProfile}
                            className="text-[#A1A1AA] hover:text-[#B42318]"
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
                        <div className="space-y-1 max-h-24 overflow-y-auto overscroll-contain pr-0.5">
                          {gpxProfile.climbs.slice(0, 3).map((c) => (
                            <div
                              key={c.index}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white text-[11px] num-tabular"
                            >
                              <span className="truncate text-[#18181B]">
                                <strong className="text-[#D94E1F] font-semibold mr-1">
                                  {c.category}
                                </strong>
                                km {c.startKm}–{c.endKm} · {c.lengthKm}km @ {c.avgGradePct}%
                              </span>
                              <span className="text-[#52525B] shrink-0">约 {c.estMinutes}m</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {gpxError && <p className="mt-2 text-[11px] text-[#B42318]">{gpxError}</p>}
                </div>

                {/* Hide manual distance/elevation clutter once GPX already filled them (unless toggled) */}
                {(!gpxProfile || showManualRaceMeta) && (
                  <>
                    <div className="grid grid-cols-2 gap-1.5">
                      {RACE_PRESETS.map((p) => (
                        <button
                          key={p.type}
                          type="button"
                          onClick={() => applyPreset(p)}
                          className={`min-h-[34px] sm:min-h-0 px-2.5 py-1.5 rounded-lg text-xs touch-manipulation ${
                            raceType === p.type ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="col-span-2">
                        <label className="block text-[11px] text-[#A1A1AA] mb-1">
                          赛段 / 赛事名称
                        </label>
                        <input
                          type="text"
                          value={raceName}
                          onChange={(e) => setRaceName(e.target.value)}
                          className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#A1A1AA] mb-1">距离 (km)</label>
                        <input
                          type="number"
                          inputMode="numeric"
                          value={distanceKm}
                          onChange={(e) => setDistanceKm(Number(e.target.value))}
                          className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#A1A1AA] mb-1">爬升 (m)</label>
                        <input
                          type="number"
                          inputMode="numeric"
                          value={elevationM}
                          onChange={(e) => setElevationM(Number(e.target.value))}
                          className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                        />
                      </div>
                    </div>
                  </>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">目标挑战日</label>
                    <input
                      type="date"
                      value={raceDate}
                      onChange={(e) => setRaceDate(e.target.value)}
                      className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">每周时长 (h)</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={3}
                      max={25}
                      step={0.5}
                      value={weeklyHours}
                      onChange={(e) => {
                        userTouchedScheduleRef.current = true;
                        setWeeklyHours(Number(e.target.value));
                      }}
                      className="field w-full h-10 sm:h-9 px-3 rounded-[10px] text-[16px] sm:text-xs num-tabular"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Shared Essential Control: Available Riding Days + Progressive Disclosure for Advanced Options */}
            <div className="space-y-3 pt-3 border-t border-[#F2F2EE]">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-[11px] text-[#A1A1AA]">
                        可骑日
                        {hp &&
                        JSON.stringify([...availableDays].sort()) ===
                          JSON.stringify([...hp.inferredAvailableDays].sort())
                          ? '（已贴合近 90 天习惯）'
                          : ''}
                      </span>
                      {hp &&
                        hp.inferredAvailableDays.length >= 2 &&
                        (JSON.stringify([...availableDays].sort()) !==
                          JSON.stringify([...hp.inferredAvailableDays].sort()) ||
                          Math.abs(weeklyHours - hp.typicalWeeklyHours) >= 1.5) && (
                          <button
                            type="button"
                            onClick={() => {
                              userTouchedScheduleRef.current = true;
                              setAvailableDays(hp.inferredAvailableDays);
                              if (hp.typicalWeeklyHours >= 3) {
                                setWeeklyHours(
                                  Math.min(22, Math.max(4, Math.round(hp.typicalWeeklyHours * 2) / 2))
                                );
                              }
                            }}
                            className="text-[11px] font-medium text-[#D94E1F] hover:opacity-80 touch-manipulation"
                          >
                            按 90 天习惯填充 ({hp.typicalWeeklyHours}h)
                          </button>
                        )}
                    </div>
                    <div className="grid grid-cols-7 gap-1">
                      {WEEKDAY_LABELS.map(([num, , shortLabel]) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => {
                            userTouchedScheduleRef.current = true;
                            toggleDay(availableDays, setAvailableDays, num);
                          }}
                          className={`h-9 rounded-lg text-xs font-medium touch-manipulation ${
                            availableDays.includes(num) ? 'chip-selected' : 'chip-selectable'
                          }`}
                        >
                          {shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>

              <details className="group rounded-xl bg-[#F7F7F5] px-3 py-2">
                <summary className="list-none flex items-center justify-between gap-2 text-[11.5px] text-[#52525B] cursor-pointer select-none">
                  <span>更多偏好（力量日 / 团练 / 备忘）</span>
                  <span className="text-[11px] text-[#A1A1AA] truncate max-w-[140px]">
                    {moreOptionsSummary || '可选 ▾'}
                  </span>
                </summary>
                <div className="pt-3 mt-2 border-t border-[#EAEAE4] space-y-3">
                  <div>
                    <span className="block text-[11px] text-[#A1A1AA] mb-1">同周力量日</span>
                    <div className="grid grid-cols-7 gap-1">
                      {WEEKDAY_LABELS.map(([num, , shortLabel]) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => toggleDay(strengthDays, setStrengthDays, num)}
                          className={`h-8 rounded-lg text-xs touch-manipulation ${
                            strengthDays.includes(num) ? 'chip-selected' : 'chip-selectable bg-white'
                          }`}
                        >
                          {shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-[11.5px] text-[#52525B] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={weekendHardRide}
                      onChange={(e) => setWeekendHardRide(e.target.checked)}
                      className="w-3.5 h-3.5 rounded accent-[#D94E1F] shrink-0"
                    />
                    <span>周末有高强度团练（自动替换周中 1 次质量课）</span>
                  </label>

                  {goalMode === 'improvement' && (
                    <div>
                      <label className="block text-[11px] text-[#A1A1AA] mb-1">计划名称</label>
                      <input
                        type="text"
                        value={raceName}
                        onChange={(e) => setRaceName(e.target.value)}
                        className="field bg-white w-full h-9 px-2.5 rounded-lg text-xs"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">补充限制或偏好</label>
                    <textarea
                      rows={2}
                      value={coachNotes}
                      onChange={(e) => setCoachNotes(e.target.value)}
                      placeholder="如：工作日单次≤60m、室内台为主、生理期节奏…"
                      className="field bg-white w-full px-2.5 py-2 rounded-lg text-[16px] sm:text-xs resize-none"
                    />
                  </div>
                </div>
              </details>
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
                ? '正在为你编排课表…'
                : goalMode === 'weekly_free'
                  ? '排好这一周课表'
                  : goalMode === 'improvement'
                    ? `生成 ${durationWeeks} 周短板提升计划`
                    : gpxProfile
                      ? '基于 GPX 路书生成备赛计划'
                      : '生成赛段 / 备赛计划'}
            </button>
          </div>
        </div>
      </section>

      {/* GPX Terrain-Matched Specialty Recommended Courses (ONLY in Race / Segment mode when GPX is uploaded) */}
      {goalMode === 'race' && gpxProfile && (
        <section
          className={`bg-white rounded-[20px] p-4 sm:p-6 space-y-4 ${
            mobileStudioTab === 'chat' ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#F2F2EE]">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-[#18181B]">GPX 赛道专项推荐课程</h2>
                <span className="text-[11px] text-[#A1A1AA] num-tabular">
                  {gpxProfile.routeName} ·{' '}
                  {gpxProfile.climbs.length > 0
                    ? `${gpxProfile.climbs.length} 段核心坡`
                    : `${gpxProfile.distanceKm} km 巡航`}
                </span>
              </div>
              <p className="text-xs text-[#71717A]">
                包含 1:1 全程路书模拟与关键坡段专项课，生成计划时也会自动融入周期
              </p>
            </div>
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

                  <div className="flex items-center justify-end pt-2 border-t border-[#EAEAE4] text-xs">
                    <button
                      type="button"
                      onClick={() => onSelectWorkout?.(rec.workout)}
                      className="btn-surface bg-white hover:bg-[#EFEFED] min-h-[36px] sm:min-h-0 sm:h-7.5 px-3 rounded-[8px] font-medium touch-manipulation"
                    >
                      查看 / 导出
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      )}

      {/* Active / Preview Schedule Display */}
      {activePlan && (
        <div
          ref={planPreviewRef}
          className={`space-y-4 sm:space-y-5 scroll-mt-16 ${
            mobileStudioTab === 'plan' ? 'block' : 'hidden lg:block'
          }`}
        >
          {activePlan.dynamicAdjustmentAlert && (
            <div className="px-4 sm:px-5 py-3.5 rounded-[16px] bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[13px]">
              <div className="flex items-start sm:items-center gap-2.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 sm:mt-0 shrink-0" />
                <span className="text-[#52525B] leading-relaxed">
                  <strong className="text-[#18181B]">动态调课建议：</strong>
                  {activePlan.dynamicAdjustmentAlert.suggestedAction}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDismissReplacement}
                  className="min-h-[38px] sm:min-h-0 sm:h-8.5 px-2.5 rounded-[9px] text-xs font-medium text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors touch-manipulation"
                >
                  保留原课
                </button>
                <button
                  type="button"
                  onClick={handleApplyReplacement}
                  className="btn-surface min-h-[38px] sm:min-h-0 sm:h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 touch-manipulation"
                >
                  应用替换
                </button>
              </div>
            </div>
          )}

          {/* Decluttered Plan Control Header + 1-Line Holistic Revision Bar */}
          <div className="bg-white rounded-[20px] p-4 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-[#F2F2EE]">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-editorial text-lg sm:text-xl font-bold text-[#18181B]">
                    {activePlan.input.goalMode === 'race'
                      ? `${activePlan.input.raceName} · ${activePlan.input.distanceKm} km / ↗${activePlan.input.elevationM} m`
                      : activePlan.input.raceName}
                  </h2>
                  {isPlanApplied ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#15803D]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                      已排入日历
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#D94E1F]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
                      预览待应用
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#A1A1AA] num-tabular">
                  {isSingleWeekPlan
                    ? `本周 7 天自由排课（${planWorkoutDaysCount} 节骑行课）· ${planFirstDate} 至 ${activePlan.input.raceDate}`
                    : `共 ${activePlan.totalWeeks} 周（${planWorkoutDaysCount} 节骑行课）· ${
                        activePlan.input.goalMode === 'improvement' ? '复测日' : '目标日'
                      } ${activePlan.input.raceDate}${
                        activePlan.input.gpxProfile
                          ? ` · GPX ${activePlan.input.gpxProfile.climbs.length} 段坡`
                          : ''
                      }`}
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
                      className="h-10 sm:h-9 px-3 rounded-[10px] text-xs text-[#71717A] hover:text-[#B42318] disabled:opacity-50 transition-colors touch-manipulation"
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

            {/* Quiet Progressive Disclosure for Multi-Phase Timeline & Coach Strategy (keeps workout cards high above the fold) */}
            {isSingleWeekPlan ? (
              activePlan.aiCoachBrief ? (
                <p className="text-xs text-[#52525B] leading-relaxed">{activePlan.aiCoachBrief}</p>
              ) : briefLoading ? (
                <div className="flex items-center gap-2 text-xs text-[#71717A]">
                  <span className="inline-block w-3.5 h-3.5 border-2 border-[#E5E5E0] border-t-[#18181B] rounded-full animate-spin shrink-0" />
                  <span>本周课表已就绪，正在异步生成教练策略总评…</span>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 text-xs text-[#71717A]">
                  <span>{briefError || '尚未生成教练策略总评，课表可直接审阅与应用'}</span>
                  <button
                    type="button"
                    onClick={() => void fetchBriefForPlan(activePlan.id, true)}
                    className="text-[#D94E1F] font-medium shrink-0"
                  >
                    {briefError ? '重试' : '生成总评'}
                  </button>
                </div>
              )
            ) : (
              <details className="group rounded-xl bg-[#F7F7F5] px-3.5 py-2.5">
                <summary className="list-none flex items-center justify-between gap-2 text-xs font-medium text-[#18181B] cursor-pointer select-none">
                  <span>
                    阶段规划（{activePlan.phases.map((p) => p.label).join(' → ')}）与教练策略
                    {briefLoading && !activePlan.aiCoachBrief && (
                      <span className="ml-1.5 text-[11px] font-normal text-[#A1A1AA]">
                        · 总评生成中…
                      </span>
                    )}
                  </span>
                  <span className="text-[11px] text-[#A1A1AA] group-open:hidden shrink-0">
                    展开 ▾
                  </span>
                  <span className="text-[11px] text-[#A1A1AA] hidden group-open:inline shrink-0">
                    收起 ▴
                  </span>
                </summary>
                <div className="pt-3 mt-2.5 border-t border-[#EAEAE4] space-y-3.5">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {activePlan.phases.map((p, idx) => (
                      <div key={p.phase} className="space-y-1">
                        <div className="text-xs font-semibold text-[#18181B]">
                          0{idx + 1} {p.label}{' '}
                          <span className="text-[#A1A1AA] font-normal num-tabular">
                            ({p.weeks}周)
                          </span>
                        </div>
                        <p className="text-[11px] text-[#71717A] leading-snug">{p.focus}</p>
                      </div>
                    ))}
                  </div>
                  {activePlan.aiCoachBrief ? (
                    <p className="text-xs text-[#52525B] leading-relaxed whitespace-pre-line pt-2.5 border-t border-[#EAEAE4]">
                      {activePlan.aiCoachBrief}
                    </p>
                  ) : briefLoading ? (
                    <div className="pt-2.5 border-t border-[#EAEAE4] flex items-center gap-2 text-xs text-[#71717A]">
                      <span className="inline-block w-3.5 h-3.5 border-2 border-[#E5E5E0] border-t-[#18181B] rounded-full animate-spin shrink-0" />
                      <span>周期课表已就绪，正在结合近 90 天训练量异步生成教练策略总评…</span>
                    </div>
                  ) : (
                    <div className="pt-2.5 border-t border-[#EAEAE4] flex items-center justify-between gap-2 text-xs text-[#71717A]">
                      <span>{briefError || '尚未生成教练综合策略总评，课表可直接审阅与应用'}</span>
                      <button
                        type="button"
                        onClick={() => void fetchBriefForPlan(activePlan.id, true)}
                        className="text-[#D94E1F] font-medium shrink-0"
                      >
                        {briefError ? '重试' : '生成总评'}
                      </button>
                    </div>
                  )}
                </div>
              </details>
            )}

            {/* Compact Holistic Revision Bar (secondary button so Apply-to-Calendar stays the sole primary accent) */}
            <div className="space-y-2.5">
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
                  placeholder="想调整？直接说（如：每周三改长骑 / 周四休息 / 这周降强度，全周自动联动重排）…"
                  className="field flex-1 min-w-0 h-10 sm:h-9 px-3.5 rounded-[10px] text-[16px] sm:text-xs"
                />
                <button
                  type="submit"
                  disabled={revisingPlan || !reviseInput.trim()}
                  className="btn-surface h-10 sm:h-9 px-3.5 sm:px-4 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-45 touch-manipulation"
                >
                  {revisingPlan ? '重排中…' : 'AI 联动调整'}
                </button>
              </form>

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar text-xs">
                {revisionQuickChips.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={revisingPlan}
                    onClick={() => void handleRevisePlan(chip)}
                    className="chip-selectable min-h-[32px] sm:min-h-0 px-2.5 py-1 rounded-lg shrink-0 text-[11.5px] disabled:opacity-50 touch-manipulation"
                  >
                    {chip}
                  </button>
                ))}
              </div>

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

          {/* Week Tabs (omitted for 1-week free schedule; clean Chinese phase names for multi-week cycles) */}
          {!isSingleWeekPlan && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
              {weeks.map(([weekNum, wDays]) => {
                const phase = wDays[0]?.phase;
                const phaseZh = phase ? PHASE_TAB_ZH[phase] || phase : '';
                const locked = !isPro && weekNum > 1;
                return (
                  <button
                    key={weekNum}
                    type="button"
                    onClick={() => setSelectedWeek(weekNum)}
                    className={`min-h-[36px] sm:min-h-0 px-3.5 py-1.5 rounded-lg text-xs shrink-0 num-tabular touch-manipulation ${
                      selectedWeek === weekNum ? 'chip-selected' : 'chip-selectable'
                    }`}
                  >
                    第 {weekNum} 周{phaseZh ? ` · ${phaseZh}` : ''}
                    {locked ? ' · Pro' : ''}
                  </button>
                );
              })}
            </div>
          )}

          {/* Daily Cards with Authentic Colorful Z1-Z7 WorkoutBarChart */}
          {weekLocked ? (
            <div className="bg-white rounded-[20px] p-8 sm:p-10 text-center space-y-3">
              <h3 className="text-base font-semibold text-[#18181B]">
                升级 Pro 解锁第 {selectedWeek}–{activePlan.totalWeeks} 周完整计划
              </h3>
              <p className="text-xs text-[#71717A] max-w-md mx-auto leading-relaxed">
                「自由排本周」及多周周期第 1 周完全免费；升级 Pro 解锁 4–8 周短板提升与赛事全周期排课。
              </p>
              <button
                type="button"
                onClick={() => onOpenPro('plan_week_lock')}
                className="btn-primary min-h-[42px] sm:min-h-0 px-5 py-2.5 rounded-[10px] font-medium text-xs touch-manipulation"
              >
                解锁多周完整周期
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
              {currentWeekDays.map((day) => (
                <div
                  key={day.date}
                  className="bg-white rounded-[20px] p-4 sm:p-6 flex flex-col justify-between space-y-3.5"
                >
                  <div className="space-y-2.5">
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

                    <h4 className="text-sm font-semibold text-[#18181B] tracking-tight">
                      {day.title}
                    </h4>
                    <p className="text-xs text-[#71717A] leading-relaxed">{day.purpose}</p>

                    {day.workout && (
                      <button
                        type="button"
                        onClick={() => onSelectWorkout?.(day.workout!, day.date)}
                        className="block w-full pt-1 text-left"
                      >
                        <WorkoutBarChart
                          workout={day.workout}
                          compact
                          height={60}
                          ftp={profile.ftp}
                        />
                      </button>
                    )}

                    <div className="pt-2.5 border-t border-[#F2F2EE] text-[11px] text-[#A1A1AA] num-tabular flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-medium text-[#52525B]">{day.nutrition.icuNoteTitle}</span>
                      <span>
                        碳 {day.nutrition.carbLowG}–{day.nutrition.carbHighG}g · 蛋{' '}
                        {day.nutrition.proteinLowG}–{day.nutrition.proteinHighG}g · 脂{' '}
                        {day.nutrition.fatLowG}–{day.nutrition.fatHighG}g
                      </span>
                    </div>
                  </div>

                  {/* Clean Minimal Day Footer */}
                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[#F2F2EE] text-xs">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {day.workout && day.stimulusTag !== 'race_day' && (
                        <>
                          <button
                            type="button"
                            disabled={busyDayDate === day.date}
                            onClick={() => void handleDayQuickAction(day.date, 'swap_alt')}
                            className="min-h-[34px] sm:min-h-0 text-[#71717A] hover:text-[#18181B] disabled:opacity-40 transition-colors touch-manipulation"
                          >
                            {busyDayDate === day.date ? '调整中…' : '换一节'}
                          </button>
                          {(day.dayType === 'quality' || day.dayType === 'long') && (
                            <button
                              type="button"
                              disabled={busyDayDate === day.date}
                              onClick={() =>
                                void handleDayQuickAction(day.date, 'downgrade_recovery')
                              }
                              className="min-h-[34px] sm:min-h-0 text-[#71717A] hover:text-[#D94E1F] disabled:opacity-40 transition-colors touch-manipulation"
                            >
                              降阶恢复
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyDayDate === day.date}
                            onClick={() => void handleDayQuickAction(day.date, 'set_rest')}
                            className="min-h-[34px] sm:min-h-0 text-[#A1A1AA] hover:text-[#B42318] disabled:opacity-40 transition-colors touch-manipulation"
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
                          className="min-h-[34px] sm:min-h-0 text-[#71717A] hover:text-[#D94E1F] disabled:opacity-40 transition-colors touch-manipulation"
                        >
                          {busyDayDate === day.date ? '调整中…' : '+ 加练轻松有氧'}
                        </button>
                      )}
                      {icuConnected && (
                        <button
                          type="button"
                          onClick={() => setPendingPushDay({ day, kind: 'note' })}
                          className="min-h-[34px] sm:min-h-0 text-[#A1A1AA] hover:text-[#18181B] touch-manipulation"
                        >
                          营养 NOTE
                        </button>
                      )}
                    </div>

                    {day.workout && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onEditWorkoutInCustomForm(day.workout!)}
                          className="min-h-[34px] sm:min-h-0 px-1 text-[#A1A1AA] hover:text-[#18181B] transition-colors touch-manipulation"
                        >
                          微调
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectWorkout?.(day.workout!, day.date)}
                          className="btn-surface h-8 px-3 rounded-[9px] font-medium touch-manipulation"
                        >
                          查看 / 导出
                        </button>
                      </div>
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
        title="应用课表到训练日历"
        confirmLabel="确认应用到日历"
        busy={applyingPlan}
        onCancel={() => setShowApplyDialog(false)}
        onConfirm={handleConfirmApplyToCalendar}
      >
        {activePlan && (
          <div className="space-y-3 text-xs">
            <div className="p-3.5 rounded-xl bg-[#F7F7F5] space-y-1 text-[#18181B]">
              <div className="font-semibold">
                {activePlan.input.raceName} ·{' '}
                {activePlan.totalWeeks === 1
                  ? `本周 7 天（${planWorkoutDaysCount} 节骑行课表）`
                  : `共 ${activePlan.totalWeeks} 周（${planWorkoutDaysCount} 节骑行课表）`}
              </div>
              <div className="text-[#71717A] num-tabular">
                排期范围：{planFirstDate} 至 {activePlan.input.raceDate}
                {!isPro && activePlan.totalWeeks > 1 ? ' · 免费开放第 1 周，Pro 解锁全周期' : ''}
              </div>
            </div>
            <p className="text-[#71717A] leading-relaxed">
              确认后会将本方案排入「训练日历」并同步每日训练碳水预算；不会覆盖你手动排入或从 Intervals.icu 导入的课表，后续也可随时撤回。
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
        title={
          pendingPushDay?.kind === 'note'
            ? '确认写入独立营养 NOTE'
            : '确认写入原生 %FTP 课表至 ICU'
        }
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
            <p className="font-semibold text-[#111214]">
              {pendingPushDay.day.nutrition.icuNoteTitle}
            </p>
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
