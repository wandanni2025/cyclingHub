import { useEffect, useMemo, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { offlineCache } from '../services/offlineCache';
import type { AthleteProfile, HexagonDimensionKey, HexagonReport } from '../types';
import { ProgressCompareSection } from './ProgressCompareSection';

interface HexagonRadarViewProps {
  profile: AthleteProfile;
  activityCount?: number;
  hasConnectedSource?: boolean;
  syncingReal?: boolean;
  onSyncYearData?: () => Promise<void>;
  onJumpToWorkoutsByTags: (tags: string[]) => void;
  onOpenPro: (trigger?: string) => void;
}

const PROVINCES = ['全国', '浙江', '上海', '北京', '广东', '江苏', '四川', '云南', '福建', '山东'];
const FREE_VISIBLE_KEYS: Set<HexagonDimensionKey> = new Set(['threshold', 'durability']);

const ARCHETYPE_QUOTES: Record<string, string[]> = {
  Sprinter: [
    '最后两百米，空气归你，终点线归我',
    '前面尽管拉扯，收官由我接管',
    '摇车起身那一刻，胜负已经提前揭晓',
    '集团最怕的，是终点前还跟着你的轮子',
    '平时很安静，进最后五百米才开始说话',
    '让别人先飞一会儿，冲线只需要十秒钟',
    '踏频一炸，整条直道都在往后退',
    '把所有耐心存进双腿，只为终点的那一声风响',
    '冲刺不是拼命，是把爆发留到最值钱的一秒',
    '能带进终点的冲刺手，从来不需要讲道理',
    '路牌冲刺见真章，后轮只给别人留尾流',
    '风再大，也拦不住起脚那一瞬的加速度',
  ],
  Puncheur: [
    '陡坡与变速，才是打破平静的开关',
    '把心跳推到红区，才听得见风的声音',
    '别人刚缓过气，下一波进攻已经开始',
    '起伏路越乱，越是你的狩猎场',
    '三分钟陡坡，刚好够写完一场突围剧本',
    '讨厌无聊的匀速，偏爱一脚拉断集团的瞬间',
    '拉扯让人喘不过气，但你偏偏越拉越清醒',
    '真正的进攻，永远发生在别人最想喝水的时候',
    '短坡见刀锋，反复加速就是最好的宣言',
    '能接住第一次拉扯不算本事，能发动第三次才算',
    '把乳酸踩成节拍，在起伏路上主宰节奏',
    '古典赛的浪漫，藏在每一次果断出脚里',
  ],
  'Pure Climber': [
    '坡度越陡，世界越安静，山顶只留背影',
    '每一公里爬升，都在悄悄算数',
    '重力对所有人公平，除了轻盈的爬坡手',
    '把每一次呼吸，都换成海拔的刻度',
    '发卡弯之后，往往只剩自己和风声',
    '平路可以藏在集团里，进山才真正开始点名',
    '坡度上了两位数，才是双腿苏醒的时刻',
    '山从不讨好任何人，只奖励最轻盈而笃定的踏频',
    '云层在脚下，心率在掌控里',
    '别人盼着下坡，你只盼着下一个爬坡起点',
    '越接近山顶，节奏越清澈',
    '把重量留给地面，把自由交给山顶的风',
  ],
  'GC Contender': [
    '从平路巡航到高山决战，全程都在掌控之中',
    '不止赢在一个坡，而是赢在每一公里',
    '稳态输出与山顶突围，一个都不缺席',
    '长路漫漫，总成绩由双腿写下答案',
    '能守得住平路横风，也接得住山顶决战',
    '别人赢一公里，你赢的是整条赛道',
    '真正的强者，不需要靠某一次赌博翻盘',
    '高山不掉队，长程不崩盘，终点自有回响',
    '把漫长赛程拆成一格一格的稳定输出',
    '体能、耐心与判断，总在最后一天汇合',
    '从发枪到山顶，每一步都在计划之内',
    '大环赛式的底气，来自日复一日的扎实底座',
  ],
  'TT Specialist': [
    '配速稳如机器，风阻只是背景音',
    '不靠运气与跟风，每一瓦都直面逆风',
    '只要节奏咬住，时间就会站在你这边',
    '趴低身姿，把整条公路踩成一条直线',
    '不需要大集团护航，一个人就是一列火车',
    '心率像节拍器，功率曲线平得让人安心',
    '真理只在风里，也在稳稳咬住的二十分钟里',
    '把多余的动作归零，只留下向前的推进力',
    '计时赛没有借口，只有自己和秒表的对话',
    '别人靠变速制造混乱，你靠匀速消解一切',
    '一公里比一公里更稳，是最高级的掌控感',
    '逆风不慌，顺风不飘，节奏就是护城河',
  ],
  'Rouleur / Diesel': [
    '风阻很大，但你更稳',
    '顶风领骑十公里，呼吸依然平稳如常',
    '别人靠爆发抢镜，你靠稳定拖垮整个集团',
    '百公里巡航，越到后程越见真章',
    '放在车头就是最让人安心的那台巡航引擎',
    '不争前五百米的锋芒，只赢后五十公里的均速',
    '横风起时，车队最先想起的是你的后轮',
    '双腿像老式柴油机，热起来就停不下来',
    '用看似温和的巡航，一点点榨干对手的余量',
    '不需要花哨动作，稳住均速就是最大的威慑',
    '平路拉火车这件事，你天生自带气场',
    '风切开空气，你切开整段漫长平路',
  ],
  'Endurance Randonneur': [
    '别人掉速的第三小时，才是你的主场',
    '越往后程走，双腿反而越清醒',
    '耐力是最沉默的武器，总在最后显露锋芒',
    '长路漫漫，双腿自会给出答案',
    '一百公里只是热身，风景都在后半程展开',
    '当大家都在找补给站，你的心率依然波澜不惊',
    '时间会淘汰急躁，只留下节奏最稳的人',
    '把漫长距离骑成一场不紧不慢的呼吸',
    '别人的体能见底时，你的油箱才刚过半',
    '不靠一时热血，靠的是三小时后依旧在线的踏频',
    '远方从不辜负有耐心的人',
    '长距离的魅力，在于最后十公里依然笑着巡航',
  ],
  'All-Rounder': [
    '六维均衡无短板，什么赛道都能接得住',
    '能冲、能爬、也能稳，节奏永远握在自己手里',
    '没有偏科的标签，只有最难缠的全面',
    '从出发到终点，每一种剧本都能从容应对',
    '进山不虚爬坡手，平路敢跟冲刺手',
    '对手最头疼的，是猜不透你会在哪一段发力',
    '全能不是平庸，是每一种地形都有解题方案',
    '风向怎么变，你都能顺手切换状态',
    '拉扯、爬坡、巡航、抢线，全在你的射程之内',
    '把每个短板都补平，本身就是最酷的天赋',
    '不靠单一招式取胜，靠的是全天候的掌控力',
    '今天想怎么骑，赛道由你定义',
  ],
  'All-Terrain Attack': [
    '无论平路拉扯还是关键坡段，总能主动出击',
    '把心跳推到红区，在最难的一公里甩开对手',
    '地形越复杂，越看得出你的掌控力',
    '敢在关键时刻提速的人，才配改写比赛走向',
    '有氧托底，高氧破局，进退都游刃有余',
    '不是被动跟着节奏走，而是亲手把节奏拉起来',
    '遇到拉扯不慌张，正好顺势反客为主',
    '五分钟高强度，是撕开僵局最锋利的钥匙',
    '平路能顶，爬坡能攻，随时准备接管战局',
    '把训练里的每一次憋气，都变成赛场上的从容',
    '越是拉扯焦灼的时刻，越能看出引擎成色',
    '赛道起起伏伏，但主动权一直在你脚下',
  ],
};

function getQuotesForReport(report: HexagonReport): string[] {
  const direct = ARCHETYPE_QUOTES[report.riderTypeEn];
  if (direct && direct.length > 0) return direct;
  const key = report.strength?.key;
  if (key === 'sprint') return ARCHETYPE_QUOTES.Sprinter;
  if (key === 'anaerobic') return ARCHETYPE_QUOTES.Puncheur;
  if (key === 'climbing') return ARCHETYPE_QUOTES['Pure Climber'];
  if (key === 'durability') return ARCHETYPE_QUOTES['Endurance Randonneur'];
  if (key === 'threshold') return ARCHETYPE_QUOTES['TT Specialist'];
  if (key === 'vo2max') return ARCHETYPE_QUOTES['All-Terrain Attack'];
  return ARCHETYPE_QUOTES['All-Rounder'];
}

function scoreToGrade(score: number): string {
  if (score >= 90) return 'S+';
  if (score >= 82) return 'S';
  if (score >= 74) return 'A+';
  if (score >= 65) return 'A';
  if (score >= 55) return 'B+';
  return 'B';
}

function getCardAchievements(report: HexagonReport, locked: boolean): string[] {
  if (locked) return ['持久耐力', '潜力车手'];
  const badges: string[] = [];
  const sorted = [...report.dimensions].sort((a, b) => b.percentile - a.percentile);
  for (const d of sorted.slice(0, 2)) {
    const topPct = Math.max(1, Math.round(100 - d.percentile));
    if (d.key === 'threshold') badges.push(topPct <= 10 ? `铁肺阈值 · Top ${topPct}%` : '铁肺阈值');
    else if (d.key === 'durability') badges.push(topPct <= 15 ? '持久耐力' : '稳态续航');
    else if (d.key === 'climbing') badges.push(topPct <= 12 ? '山岳巡航' : '爬坡引擎');
    else if (d.key === 'vo2max') badges.push(topPct <= 12 ? '高氧上限' : '拉扯节奏');
    else if (d.key === 'sprint') badges.push('终点终结者');
    else if (d.key === 'anaerobic') badges.push('突围爆破手');
  }
  return badges.length >= 2 ? badges.slice(0, 2) : ['稳态节奏', '持续进化'];
}

function EditorialRadarSvg({
  report,
  lockedForFree,
  darkPoster = false,
  compactLabels = false,
}: {
  report: HexagonReport;
  lockedForFree: boolean;
  darkPoster?: boolean;
  compactLabels?: boolean;
}) {
  const cx = 160;
  const cy = 158;
  const radius = 90;
  const dims = report.dimensions;
  const angles = dims.map((_, i) => -Math.PI / 2 + (i * 2 * Math.PI) / 6);

  const pt = (r: number, idx: number) => {
    const a = angles[idx];
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
  };

  const ringPolygons = [0.25, 0.5, 0.75, 1.0].map((frac) =>
    angles.map((_, i) => pt(radius * frac, i).join(',')).join(' ')
  );
  const medianPoly = angles.map((_, i) => pt(radius * 0.635, i).join(',')).join(' ');
  const userPoly = dims
    .map((d, i) => {
      const displayScore = lockedForFree && !FREE_VISIBLE_KEYS.has(d.key) ? 56 : d.score;
      return pt((radius * displayScore) / 100, i).join(',');
    })
    .join(' ');

  const gridStroke = darkPoster ? '#2A2D34' : '#E2E0D8';
  const medianStroke = darkPoster ? '#525660' : '#C5C2B8';
  const accentStroke = darkPoster ? '#E85A2A' : '#D94E1F';
  const accentFill = darkPoster ? 'rgba(232, 90, 42, 0.22)' : 'rgba(217, 78, 31, 0.14)';
  const vertexFill = darkPoster ? '#E85A2A' : '#111214';
  const vertexStroke = darkPoster ? '#131417' : '#F8F7F3';
  const labelFill = darkPoster ? '#ECEEF2' : '#111214';
  const subLabelFill = darkPoster ? '#E85A2A' : '#D94E1F';
  const mutedSubFill = darkPoster ? '#7C818C' : '#8C9099';

  return (
    <svg viewBox="-26 0 372 318" className="w-full max-w-[356px] mx-auto select-none">
      {ringPolygons.map((points, idx) => (
        <polygon
          key={idx}
          points={points}
          fill="none"
          stroke={gridStroke}
          strokeWidth={idx === 3 ? 1.1 : 0.75}
        />
      ))}

      {angles.map((_, i) => {
        const [x, y] = pt(radius, i);
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke={gridStroke} strokeWidth={0.75} />;
      })}

      {/* National median dashed reference */}
      <polygon
        points={medianPoly}
        fill="none"
        stroke={medianStroke}
        strokeDasharray="3 3"
        strokeWidth={0.95}
      />

      {/* Athlete polygon */}
      <polygon
        points={userPoly}
        fill={accentFill}
        stroke={accentStroke}
        strokeWidth={2}
        strokeLinejoin="round"
      />

      {dims.map((d, i) => {
        const locked = lockedForFree && !FREE_VISIBLE_KEYS.has(d.key);
        const displayScore = locked ? 56 : d.score;
        const [vx, vy] = pt((radius * displayScore) / 100, i);
        const a = angles[i];
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const isRight = cosA > 0.2;
        const isLeft = cosA < -0.2;
        const anchor: 'start' | 'end' | 'middle' = isRight ? 'start' : isLeft ? 'end' : 'middle';
        const lx = isRight
          ? cx + (radius + (compactLabels ? 12 : 14)) * cosA
          : isLeft
            ? cx + (radius + (compactLabels ? 12 : 14)) * cosA
            : cx;
        const ly =
          !isRight && !isLeft
            ? sinA < 0
              ? cy - radius - 22
              : cy + radius + 16
            : cy + (radius + 10) * sinA;
        const topPct = Math.max(1, Math.round(100 - d.percentile));
        const highlightTop = !locked && topPct <= 15;
        return (
          <g key={d.key}>
            <circle
              cx={vx}
              cy={vy}
              r={3.5}
              fill={locked ? medianStroke : vertexFill}
              stroke={vertexStroke}
              strokeWidth={1.4}
            />
            <text x={lx} y={ly - 2} textAnchor={anchor} fill={labelFill} fontSize="11.5" fontWeight="600">
              {d.shortLabel}
            </text>
            <text
              x={lx}
              y={ly + 11}
              textAnchor={anchor}
              fill={locked ? mutedSubFill : highlightTop ? subLabelFill : mutedSubFill}
              fontSize="9.5"
              fontWeight={highlightTop ? '600' : '400'}
            >
              {locked ? 'PRO' : `Top ${topPct}%`}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function HexagonRadarView({
  profile,
  activityCount = 0,
  hasConnectedSource = false,
  syncingReal = false,
  onSyncYearData,
  onJumpToWorkoutsByTags,
  onOpenPro,
}: HexagonRadarViewProps) {
  const [gender, setGender] = useState<'ALL' | 'M' | 'F'>(profile.gender);
  const [weightBand, setWeightBand] = useState<'ALL' | '<55' | '55-65' | '65-75' | '75+'>('ALL');
  const [ageGroup, setAgeGroup] = useState<'ALL' | '18-29' | '30-39' | '40-49' | '50+'>('ALL');
  const [province, setProvince] = useState<string>('全国');
  const initialCached = useMemo(
    () =>
      offlineCache.readRadarSync(profile.id, {
        gender: profile.gender,
        weightBand: 'ALL',
        ageGroup: 'ALL',
        province: '全国',
      }),
    [profile.id, profile.gender]
  );
  const [report, setReport] = useState<HexagonReport | null>(() => initialCached?.report || null);
  const [aiAdvice, setAiAdvice] = useState<string>(() => initialCached?.aiAdvice || '');
  const [loading, setLoading] = useState(!initialCached?.report);
  const [refreshingBg, setRefreshingBg] = useState(false);
  const [loadingAi, setLoadingAi] = useState(false);
  const [posterFormat, setPosterFormat] = useState<'xhs' | 'wechat' | 'strava'>('xhs');
  const [posterTheme, setPosterTheme] = useState<'light' | 'dark'>('light');
  const [quoteIdx, setQuoteIdx] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'fallback'>('idle');
  const [posterDataUrl, setPosterDataUrl] = useState<string | null>(null);
  const [renderingImg, setRenderingImg] = useState(false);
  const posterRef = useRef<HTMLDivElement>(null);

  const isTouchDevice = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia?.('(pointer: coarse)').matches ||
      /MicroMessenger|iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || '')
    );
  }, []);

  useEffect(() => {
    let active = true;
    const cohort = { gender, weightBand, ageGroup, province };
    const cached = offlineCache.readRadarSync(profile.id, cohort);
    if (cached?.report) {
      setReport(cached.report);
      if (cached.aiAdvice && !aiAdvice) setAiAdvice(cached.aiAdvice);
      setLoading(false);
      setRefreshingBg(true);
    } else {
      setLoading(true);
    }

    apiClient
      .getHexagonReport(cohort, false)
      .then((res) => {
        if (!active) return;
        setReport(res.report);
        offlineCache.saveRadar(profile.id, cohort, res.report);
      })
      .catch(() => {
        // Offline / flaky network: keep displaying cached report seamlessly
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          setRefreshingBg(false);
        }
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.id, gender, weightBand, ageGroup, province, profile.membership, profile.ftp, profile.weightKg, activityCount]);

  const handleAskAiDiagnosis = async () => {
    analytics.track('radar_ai_diagnosis', { lockedForFree: Boolean(report?.lockedForFree) });
    if (report?.lockedForFree) {
      onOpenPro('radar_ai_lock');
      return;
    }
    setLoadingAi(true);
    try {
      const cohort = { gender, weightBand, ageGroup, province };
      const res = await apiClient.getHexagonReport(cohort, true);
      setReport(res.report);
      setAiAdvice(res.aiAdvice || '');
      offlineCache.saveRadar(profile.id, cohort, res.report, res.aiAdvice || '');
    } finally {
      setLoadingAi(false);
    }
  };

  const renderPosterDataUrl = async (): Promise<string | null> => {
    if (!posterRef.current) return null;
    if ((document as any).fonts?.ready) {
      try {
        await (document as any).fonts.ready;
      } catch {
        // ignore
      }
    }
    return toPng(posterRef.current, {
      pixelRatio: 2,
      cacheBust: true,
      backgroundColor: posterTheme === 'dark' ? '#131417' : '#F8F7F3',
    });
  };

  const posterSignature = useMemo(() => {
    if (!report) return '';
    const dimsSig = report.dimensions.map((d) => `${d.key}:${d.score}:${d.percentile}`).join('|');
    return `${posterFormat}_${posterTheme}_${quoteIdx ?? 0}_${province}_${profile.nickname}_${report.overallScore}_${report.overallPercentile}_${report.riderTypeEn}_${dimsSig}`;
  }, [report, posterFormat, posterTheme, quoteIdx, province, profile.nickname]);

  // Pre-render a real PNG <img> overlay whenever unlocked card changes so mobile/WeChat users
  // can directly long-press the card to save to Photos, and desktop users can right-click copy!
  // Uses IndexedDB PNG cache so refreshes don't re-run expensive html-to-image canvas rendering.
  useEffect(() => {
    if (!report || report.lockedForFree || !posterSignature) {
      setPosterDataUrl(null);
      return;
    }
    let cancelled = false;
    let timer: number | undefined;

    offlineCache.readPosterPng(profile.id, posterSignature).then((cachedPng) => {
      if (cancelled) return;
      if (cachedPng) {
        setPosterDataUrl(cachedPng);
        setRenderingImg(false);
        return;
      }
      setPosterDataUrl(null);
      setRenderingImg(true);
      timer = window.setTimeout(() => {
        renderPosterDataUrl()
          .then((url) => {
            if (!cancelled && url) {
              setPosterDataUrl(url);
              offlineCache.savePosterPng(profile.id, posterSignature, url);
            }
          })
          .catch(() => {})
          .finally(() => {
            if (!cancelled) setRenderingImg(false);
          });
      }, 180);
    });

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posterSignature, report?.lockedForFree, profile.id]);

  const handleCopyPoster = async () => {
    analytics.track('poster_copy_click', {
      format: posterFormat,
      theme: posterTheme,
      lockedForFree: Boolean(report?.lockedForFree),
    });
    if (report?.lockedForFree) {
      onOpenPro('radar_poster_copy_lock');
      return;
    }
    if (!posterRef.current) return;
    setCopyState('copying');
    try {
      const getPngBlob = async (): Promise<Blob> => {
        const url = posterDataUrl || (await renderPosterDataUrl());
        if (!url) throw new Error('无法生成卡片图片');
        if (!posterDataUrl) setPosterDataUrl(url);
        const resp = await fetch(url);
        return resp.blob();
      };

      const ClipboardItemCtor = (window as any).ClipboardItem;
      if (navigator.clipboard?.write && ClipboardItemCtor) {
        // Pass Promise<Blob> directly inside click handler so Safari preserves user gesture!
        const item = new ClipboardItemCtor({ 'image/png': getPngBlob() });
        await navigator.clipboard.write([item]);
        setCopyState('copied');
        window.setTimeout(() => setCopyState('idle'), 2600);
        return;
      }
      throw new Error('clipboard_unsupported');
    } catch {
      // Fallback: download PNG so the user still gets the image cleanly
      setCopyState('fallback');
      await handleExportPoster();
      window.setTimeout(() => setCopyState('idle'), 3000);
    }
  };

  const handleExportPoster = async () => {
    analytics.track('poster_download_click', {
      format: posterFormat,
      theme: posterTheme,
      lockedForFree: Boolean(report?.lockedForFree),
    });
    if (report?.lockedForFree) {
      onOpenPro('radar_poster_download_lock');
      return;
    }
    if (!posterRef.current) return;
    setExporting(true);
    try {
      const dataUrl = posterDataUrl || (await renderPosterDataUrl());
      if (!dataUrl) return;
      if (!posterDataUrl) setPosterDataUrl(dataUrl);
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `CyclingHub_能力雷达_${posterFormat}_${posterTheme}.png`;
      a.click();
    } finally {
      setExporting(false);
    }
  };

  if (loading && !report) {
    return <div className="py-20 text-center text-[#8C9099] text-sm">正在计算连续时间窗六边形能力模型…</div>;
  }
  if (!report) return null;

  const isLocked = report.lockedForFree;
  const overallGrade = scoreToGrade(report.overallScore);
  const achievements = getCardAchievements(report, isLocked);
  const archetypeQuotes = getQuotesForReport(report);
  const activeQuoteIdx = quoteIdx ?? 0;
  const activeQuote = archetypeQuotes[activeQuoteIdx % archetypeQuotes.length];
  const isDarkPoster = posterTheme === 'dark';
  const posterAspectClass =
    posterFormat === 'xhs'
      ? 'max-w-[380px] min-h-[515px]'
      : posterFormat === 'wechat'
        ? 'max-w-[400px] min-h-[420px]'
        : 'max-w-[580px] min-h-[340px]';

  return (
    <div className="space-y-6">
      {/* Quiet Top Filter Strip */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap text-xs">
          <span className="text-[#8C9099] mr-1">对标人群</span>
          <select
            value={gender}
            onChange={(e) => {
              analytics.track('radar_cohort_change', { dimension: 'gender', value: e.target.value });
              setGender(e.target.value as any);
            }}
            className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            <option value="ALL">全性别</option>
            <option value="M">男子组</option>
            <option value="F">女子组</option>
          </select>
          <select
            value={weightBand}
            onChange={(e) => {
              analytics.track('radar_cohort_change', { dimension: 'weightBand', value: e.target.value });
              setWeightBand(e.target.value as any);
            }}
            className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            <option value="ALL">全量级</option>
            <option value="<55">&lt; 55 kg</option>
            <option value="55-65">55–65 kg</option>
            <option value="65-75">65–75 kg</option>
            <option value="75+">75+ kg</option>
          </select>
          <select
            value={ageGroup}
            onChange={(e) => {
              analytics.track('radar_cohort_change', { dimension: 'ageGroup', value: e.target.value });
              setAgeGroup(e.target.value as any);
            }}
            className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            <option value="ALL">全年龄段</option>
            <option value="18-29">18–29 岁</option>
            <option value="30-39">30–39 岁</option>
            <option value="40-49">40–49 岁</option>
            <option value="50+">50+ 岁</option>
          </select>
          <select
            value={province}
            onChange={(e) => {
              analytics.track('radar_cohort_change', { dimension: 'province', value: e.target.value });
              setProvince(e.target.value);
            }}
            className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            {PROVINCES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {refreshingBg && !syncingReal && (
            <span className="text-[11px] text-[#8C9099]">后台校验中…</span>
          )}
          {hasConnectedSource && onSyncYearData && (
            <button
              type="button"
              disabled={syncingReal}
              onClick={onSyncYearData}
              className="px-3.5 py-2 rounded-xl bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] text-xs font-medium transition-colors disabled:opacity-50"
            >
              {syncingReal ? '正在同步近 1 年数据…' : '同步近 1 年峰值数据'}
            </button>
          )}
          {isLocked && (
            <button
              type="button"
              onClick={() => onOpenPro('radar_banner')}
              className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium transition-colors"
            >
              升级 Pro 解锁全部 6 维与精准分位
            </button>
          )}
        </div>
      </section>

      {/* Main 2-Column Swiss Editorial Layout (matching Scheme B mockup) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Pure White Hexagon Radar Card */}
        <div className="lg:col-span-6 bg-white border border-[#E5E4DF] rounded-2xl p-6 flex flex-col justify-between space-y-5">
          <div className="flex items-baseline justify-between gap-4 flex-wrap">
            <h1 className="font-editorial text-2xl sm:text-[26px] font-bold text-[#111214]">
              {report.riderType}
            </h1>
            <div className="flex items-baseline gap-1.5 text-right">
              <span className="text-xs text-[#5E626B]">超越{province}</span>
              <span className="text-3xl sm:text-4xl font-bold text-[#111214] num-tabular leading-none">
                {isLocked
                  ? `${Math.max(10, Math.floor(report.overallPercentile / 10) * 10)}–${Math.min(95, Math.ceil(report.overallPercentile / 10) * 10)}%`
                  : `${report.overallPercentile}%`}
              </span>
              <span className="text-xs text-[#5E626B]">的人</span>
            </div>
          </div>

          <EditorialRadarSvg report={report} lockedForFree={isLocked} />

          <p className="text-xs text-[#5E626B] leading-relaxed pt-3 border-t border-[#F1F0EB]">
            {report.riderSummary}
          </p>
        </div>

        {/* Right: Clean 6-Row Swiss Metric Table + Limiter CTA + StepFun Editorial Note */}
        <div className="lg:col-span-6 space-y-5">
          <div className="bg-white border border-[#E5E4DF] rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="font-editorial text-lg font-semibold text-[#111214]">能力维度数据</h2>
              <span className="text-[11px] text-[#8C9099]">连续时间窗 CP1–CP60</span>
            </div>

            <div className="space-y-4">
              {report.dimensions.map((d) => {
                const dimLocked = isLocked && !FREE_VISIBLE_KEYS.has(d.key);
                const isLimiter = d.key === report.limiter.key;
                return (
                  <div key={d.key} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-medium text-[#111214]">{d.shortLabel}</span>
                        <span className="text-[#8C9099] truncate hidden sm:inline">{d.label}</span>
                        {isLimiter && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-[#D94E1F] font-medium">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
                            短板
                          </span>
                        )}
                      </div>

                      {dimLocked ? (
                        <button
                          type="button"
                          onClick={() => onOpenPro('radar_dim_lock')}
                          className="text-[11px] text-[#D94E1F] hover:underline font-medium shrink-0"
                        >
                          Pro 解锁分位
                        </button>
                      ) : (
                        <div className="flex items-center gap-3 shrink-0 num-tabular">
                          <span className="text-[#8C9099]">高于 {d.percentile}%</span>
                          <span className="font-semibold text-[#111214] w-20 text-right">
                            {d.rawValue} <span className="font-normal text-[#8C9099]">{d.rawUnit}</span>
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="h-1.5 rounded-full bg-[#EFECE6] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          dimLocked
                            ? 'bg-[#D5D3CC] w-1/2'
                            : isLimiter
                              ? 'bg-[#D94E1F]'
                              : 'bg-[#111214]'
                        }`}
                        style={dimLocked ? undefined : { width: `${d.percentile}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Single Terracotta Limiter Action Row */}
            <div className="pt-4 border-t border-[#F1F0EB] flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-xs">
                <span className="w-2 h-2 rounded-full bg-[#D94E1F]" />
                <span className="text-[#5E626B]">
                  第一短板：<strong className="text-[#111214]">{report.limiter.label}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => onJumpToWorkoutsByTags(report.limiter.recommendedTags)}
                className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium transition-colors"
              >
                去练补强课表 →
              </button>
            </div>
          </div>

          {/* AI Coach Editorial Diagnosis */}
          <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 border-l-2 border-l-[#D94E1F] space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-sm font-semibold text-[#111214]">AI 教练补短板诊断</span>
              <button
                type="button"
                disabled={loadingAi}
                onClick={handleAskAiDiagnosis}
                className="px-3.5 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium disabled:opacity-50"
              >
                {loadingAi ? '分析中…' : isLocked ? 'Pro 生成诊断' : '生成深度诊断'}
              </button>
            </div>
            <p className="text-xs text-[#5E626B] leading-relaxed whitespace-pre-line">
              {aiAdvice || '点击「生成深度诊断」，结合你的 6 维连续窗数据输出未来 4 周补强方案。'}
            </p>
          </div>
        </div>
      </div>

      {/* Shareable Card Studio — Scheme 2 Swiss-Editorial RPG Stat Card (zero FTP/weight exposed) */}
      <section className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-6 space-y-5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h3 className="font-editorial text-lg font-semibold text-[#111214]">晒图成就卡导出（小红书 / 微信 / Strava）</h3>
            <p className="text-xs text-[#8C9099] mt-0.5">
              游戏属性面板风格，默认隐藏 FTP 与体重，仅展示综合战力、评级与成就标签
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => {
                const nextIdx = (activeQuoteIdx + 1) % archetypeQuotes.length;
                analytics.track('poster_quote_shuffle', {
                  quoteIdx: nextIdx,
                  riderTypeEn: report.riderTypeEn,
                });
                setQuoteIdx(nextIdx);
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs border bg-white border-[#E5E4DF] text-[#5E626B] hover:text-[#111214] hover:border-[#B8B6AE] transition-colors"
              title="切换卡片底部金句"
            >
              换一句金句
            </button>
            <div className="inline-flex rounded-lg border border-[#E5E4DF] p-0.5 bg-[#FAF9F6] text-xs">
              <button
                type="button"
                onClick={() => {
                  analytics.track('poster_theme_switch', { theme: 'light' });
                  setPosterTheme('light');
                }}
                className={`px-2.5 py-1 rounded-md ${
                  !isDarkPoster ? 'bg-white text-[#111214] font-medium shadow-xs' : 'text-[#8C9099]'
                }`}
              >
                纸白 RPG
              </button>
              <button
                type="button"
                onClick={() => {
                  analytics.track('poster_theme_switch', { theme: 'dark' });
                  setPosterTheme('dark');
                }}
                className={`px-2.5 py-1 rounded-md ${
                  isDarkPoster ? 'bg-[#131417] text-white font-medium' : 'text-[#8C9099]'
                }`}
              >
                暗夜面板
              </button>
            </div>
            {(
              [
                ['xhs', '3:4'],
                ['wechat', '1:1'],
                ['strava', '16:9'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  analytics.track('poster_format_switch', { format: k });
                  setPosterFormat(k);
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs border num-tabular ${
                  posterFormat === k
                    ? 'bg-[#111214] border-[#111214] text-white font-medium'
                    : 'bg-white border-[#E5E4DF] text-[#5E626B]'
                }`}
              >
                {label}
              </button>
            ))}
            {!isTouchDevice && (
              <button
                type="button"
                disabled={copyState === 'copying'}
                onClick={handleCopyPoster}
                className="px-4 py-1.5 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium disabled:opacity-50 transition-colors"
              >
                {copyState === 'copying'
                  ? '复制中…'
                  : copyState === 'copied'
                    ? '已复制图片 ✓'
                    : copyState === 'fallback'
                      ? '已自动下载 PNG'
                      : isLocked
                        ? 'Pro 复制成就卡'
                        : '复制图片'}
              </button>
            )}
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportPoster}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50 transition-colors ${
                isTouchDevice
                  ? 'bg-[#D94E1F] hover:bg-[#BF4117] text-white'
                  : 'bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214]'
              }`}
            >
              {exporting ? '生成中…' : isLocked ? 'Pro 保存 PNG' : '下载 PNG'}
            </button>
          </div>
        </div>

        <div className="flex flex-col items-center py-3 gap-3">
          <div className={`relative w-full flex ${posterAspectClass}`}>
            <div
              ref={posterRef}
              className={`relative w-full flex-1 rounded-xl border p-5 sm:p-6 flex flex-col justify-between overflow-hidden shadow-[0_12px_36px_rgba(17,18,20,0.08)] ${
                isDarkPoster
                  ? 'bg-[#131417] border-[#2A2D33] text-[#F3F4F6]'
                  : 'bg-[#F8F7F3] border-[#DFDDD4] text-[#111214]'
              }`}
            >
            {/* Subtle Swiss precision corner registration ticks (+) */}
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-2.5 border ${
                isDarkPoster ? 'border-[#252830]' : 'border-[#E6E4DC]'
              }`}
            >
              <span className={`absolute -top-1.5 -left-1 text-[10px] leading-none font-mono ${isDarkPoster ? 'text-[#525660]' : 'text-[#B4B1A6]'}`}>+</span>
              <span className={`absolute -top-1.5 -right-1 text-[10px] leading-none font-mono ${isDarkPoster ? 'text-[#525660]' : 'text-[#B4B1A6]'}`}>+</span>
              <span className={`absolute -bottom-1.5 -left-1 text-[10px] leading-none font-mono ${isDarkPoster ? 'text-[#525660]' : 'text-[#B4B1A6]'}`}>+</span>
              <span className={`absolute -bottom-1.5 -right-1 text-[10px] leading-none font-mono ${isDarkPoster ? 'text-[#525660]' : 'text-[#B4B1A6]'}`}>+</span>
            </div>

            {/* Header: RPG Rank Stamp + Overall Score + Archetype + National Percentile */}
            <div className={`relative z-10 pb-3.5 border-b ${isDarkPoster ? 'border-[#252830]' : 'border-[#E6E4DC]'}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`px-2 py-0.5 text-[11px] font-bold tracking-wider uppercase rounded-xs num-tabular ${
                      isDarkPoster ? 'bg-[#E85A2A] text-white' : 'bg-[#111214] text-white'
                    }`}
                  >
                    RANK {isLocked ? '?' : overallGrade}
                  </span>
                  <span className="text-3xl font-bold leading-none num-tabular tracking-tight">
                    {isLocked ? '--' : Math.round(report.overallScore)}
                  </span>
                </div>
                <div className={`text-xs num-tabular ${isDarkPoster ? 'text-[#9CA3AF]' : 'text-[#5E626B]'}`}>
                  超越{province}{' '}
                  <strong className={isDarkPoster ? 'text-white font-semibold' : 'text-[#111214] font-semibold'}>
                    {isLocked ? 'XX%' : `${report.overallPercentile}%`}
                  </strong>
                </div>
              </div>

              <div className="mt-2.5 space-y-0.5">
                <div
                  className={`text-[12px] font-medium leading-snug break-words ${
                    isDarkPoster ? 'text-[#A0A5B1]' : 'text-[#5E626B]'
                  }`}
                >
                  {profile.nickname}
                </div>
                <div className="flex items-baseline justify-between gap-2 flex-wrap">
                  <div className="font-editorial text-[16px] font-bold tracking-tight leading-snug">
                    {isLocked ? '骑行潜力画像' : report.riderType}
                  </div>
                  <span
                    className={`text-[10px] tracking-wider uppercase shrink-0 ${
                      isDarkPoster ? 'text-[#6B7280]' : 'text-[#9A978D]'
                    }`}
                  >
                    {isLocked ? 'PREVIEW' : report.riderTypeEn}
                  </span>
                </div>
              </div>
            </div>

            {/* Body: Center Hexagon Radar + 2x3 RPG Attribute Progress Bars */}
            <div
              className={`relative z-10 py-3 ${
                posterFormat === 'strava'
                  ? 'space-y-3.5 sm:space-y-0 sm:grid sm:grid-cols-12 sm:items-center sm:gap-4'
                  : 'space-y-3.5'
              }`}
            >
              <div className={posterFormat === 'strava' ? 'max-w-[248px] mx-auto sm:max-w-none sm:col-span-5' : 'max-w-[258px] mx-auto'}>
                <EditorialRadarSvg
                  report={report}
                  lockedForFree={isLocked}
                  darkPoster={isDarkPoster}
                  compactLabels
                />
              </div>

              <div className={posterFormat === 'strava' ? 'col-span-7 space-y-3' : 'space-y-3'}>
                {/* 2x3 RPG Segmented Attribute Bars (0-100 Score & Grade only — ZERO FTP/watts!) */}
                <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
                  {report.dimensions.map((d) => {
                    const dimLocked = isLocked && !FREE_VISIBLE_KEYS.has(d.key);
                    const grade = scoreToGrade(d.score);
                    const fillWidth = dimLocked ? 42 : Math.max(12, Math.min(100, Math.round(d.score)));
                    const isTopTier = !dimLocked && (grade === 'S+' || grade === 'S');
                    return (
                      <div key={d.key} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] gap-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold truncate">{d.shortLabel}</span>
                            <span
                              className={`px-1 py-[1px] text-[9px] font-semibold leading-none rounded-xs border num-tabular ${
                                dimLocked
                                  ? isDarkPoster
                                    ? 'border-[#323640] text-[#7C818C]'
                                    : 'border-[#DCD9D0] text-[#9A978D]'
                                  : isTopTier
                                    ? isDarkPoster
                                      ? 'border-[#E85A2A]/60 text-[#E85A2A] bg-[#E85A2A]/10'
                                      : 'border-[#D94E1F]/40 text-[#D94E1F] bg-[#D94E1F]/5'
                                    : isDarkPoster
                                      ? 'border-[#323640] text-[#A0A5B1]'
                                      : 'border-[#D4D1C7] text-[#5E626B]'
                              }`}
                            >
                              {dimLocked ? 'PRO' : grade}
                            </span>
                          </div>
                          <span className={`font-bold num-tabular ${dimLocked ? 'opacity-45' : ''}`}>
                            {dimLocked ? '--' : Math.round(d.score)}
                          </span>
                        </div>
                        <div
                          className={`h-[3.5px] rounded-full overflow-hidden ${
                            isDarkPoster ? 'bg-[#252830]' : 'bg-[#E6E4DC]'
                          }`}
                        >
                          <div
                            className={`h-full rounded-full ${
                              dimLocked
                                ? isDarkPoster
                                  ? 'bg-[#3C404B]'
                                  : 'bg-[#CCC9BE]'
                                : isDarkPoster
                                  ? 'bg-[#E85A2A]'
                                  : 'bg-[#D94E1F]'
                            }`}
                            style={{ width: `${fillWidth}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Understated Achievement Pills */}
                <div className="flex items-center justify-center gap-2 pt-1 flex-wrap">
                  {achievements.map((badge, idx) => (
                    <div key={badge} className="inline-flex items-center gap-2">
                      {idx > 0 && (
                        <span className={isDarkPoster ? 'text-[#4B505C]' : 'text-[#C5C2B8]'}>·</span>
                      )}
                      <span
                        className={`px-2.5 py-0.5 rounded-sm border text-[10px] font-medium ${
                          isDarkPoster
                            ? 'bg-[#1B1D22] border-[#2E323C] text-[#D1D5DB]'
                            : 'bg-white/80 border-[#DCD9D0] text-[#3A3D45]'
                        }`}
                      >
                        {badge}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Emotional Quote + Clean Minimal Footer (Zero FTP/Weight!) */}
            <div className="relative z-10 space-y-2.5 pt-2">
              <p
                className={`font-editorial text-center text-[13px] tracking-wide ${
                  isDarkPoster ? 'text-[#D1D5DB]' : 'text-[#2B2D33]'
                }`}
              >
                {activeQuote}
              </p>

              <div
                className={`flex items-center justify-between text-[10px] pt-2 border-t num-tabular tracking-wider ${
                  isDarkPoster
                    ? 'border-[#252830] text-[#7C818C]'
                    : 'border-[#E6E4DC] text-[#8C9099]'
                }`}
              >
                <span>CYCLINGHUB · S2026</span>
                <span>hub.cycline.top</span>
              </div>
            </div>
            </div>

            {/* Real PNG <img> overlay outside posterRef: enables native mobile/WeChat long-press save & desktop right-click copy */}
            {!isLocked && posterDataUrl && (
              <img
                src={posterDataUrl}
                alt={`${profile.nickname} 骑行成就卡`}
                draggable={false}
                style={{ WebkitTouchCallout: 'default', WebkitUserSelect: 'none' }}
                className="absolute inset-0 w-full h-full object-contain rounded-xl z-20"
              />
            )}
          </div>

          <div className="text-[11px] text-[#8C9099] text-center">
            {isLocked
              ? '升级 Pro 后解锁高清成就卡：手机端长按直接保存相册，电脑端一键复制图片粘贴分享'
              : isTouchDevice
                ? renderingImg && !posterDataUrl
                  ? '正在生成高清卡片，稍候即可长按保存…'
                  : '长按上方成就卡即可保存到相册或直接转发给车友'
                : '点击右上角「复制图片」可直接 ⌘V / Ctrl+V 粘贴到微信，或右键卡片复制 · 手机打开支持长按保存'}
          </div>
        </div>
      </section>

      {/* Multi-Period CP & Aerobic Efficiency Progress Comparison */}
      <ProgressCompareSection
        userId={profile.id}
        refreshKey={activityCount}
        hasConnectedSource={hasConnectedSource}
        syncingReal={syncingReal}
        onSyncYearData={onSyncYearData}
      />
    </div>
  );
}
