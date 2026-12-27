import { useEffect, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import { apiClient } from '../services/apiClient';
import type { AthleteProfile, HexagonDimensionKey, HexagonReport } from '../types';

interface HexagonRadarViewProps {
  profile: AthleteProfile;
  onJumpToWorkoutsByTags: (tags: string[]) => void;
  onOpenPro: () => void;
}

const PROVINCES = ['全国', '浙江', '上海', '北京', '广东', '江苏', '四川', '云南', '福建', '山东'];

// Free tier preview shows Threshold (FTP) + Durability unlocked; other 4 blurred as conversion hook
const FREE_VISIBLE_KEYS: Set<HexagonDimensionKey> = new Set(['threshold', 'durability']);

function RadarSvg({
  report,
  lockedForFree,
}: {
  report: HexagonReport;
  lockedForFree: boolean;
}) {
  const cx = 160;
  const cy = 155;
  const radius = 108;
  const dims = report.dimensions;
  const angles = dims.map((_, i) => -Math.PI / 2 + (i * 2 * Math.PI) / 6);

  const pt = (r: number, idx: number) => {
    const a = angles[idx];
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
  };

  const ringPolygons = [0.25, 0.5, 0.75, 1.0].map((frac) =>
    angles.map((_, i) => pt(radius * frac, i).join(',')).join(' ')
  );

  // National 50th percentile reference hexagon (score ~63.5)
  const medianPoly = angles.map((_, i) => pt(radius * 0.635, i).join(',')).join(' ');

  const userPoly = dims
    .map((d, i) => {
      const displayScore = lockedForFree && !FREE_VISIBLE_KEYS.has(d.key) ? 58 : d.score;
      return pt((radius * displayScore) / 100, i).join(',');
    })
    .join(' ');

  return (
    <svg viewBox="0 0 320 310" className="w-full max-w-[340px] mx-auto select-none">
      <defs>
        <linearGradient id="hexFill" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#10b981" stopOpacity="0.32" />
        </linearGradient>
      </defs>

      {/* Grid rings */}
      {ringPolygons.map((points, idx) => (
        <polygon
          key={idx}
          points={points}
          fill="none"
          stroke="#374151"
          strokeOpacity={idx === 3 ? 0.9 : 0.45}
          strokeWidth={1}
        />
      ))}

      {/* Axis spokes */}
      {angles.map((_, i) => {
        const [x, y] = pt(radius, i);
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="#374151" strokeOpacity={0.5} />;
      })}

      {/* Cohort 50% median line */}
      <polygon
        points={medianPoly}
        fill="none"
        stroke="#9ca3af"
        strokeDasharray="4 3"
        strokeWidth={1.2}
        strokeOpacity={0.7}
      />

      {/* User ability polygon */}
      <polygon
        points={userPoly}
        fill="url(#hexFill)"
        stroke="#22d3ee"
        strokeWidth={2.2}
        strokeLinejoin="round"
      />

      {/* Vertices & labels */}
      {dims.map((d, i) => {
        const locked = lockedForFree && !FREE_VISIBLE_KEYS.has(d.key);
        const displayScore = locked ? 58 : d.score;
        const [vx, vy] = pt((radius * displayScore) / 100, i);
        const [lx, ly] = pt(radius + 24, i);
        return (
          <g key={d.key}>
            <circle
              cx={vx}
              cy={vy}
              r={4}
              fill={locked ? '#6b7280' : d.key === report.limiter.key ? '#f59e0b' : '#22d3ee'}
              stroke="#030712"
              strokeWidth={1.5}
            />
            <text
              x={lx}
              y={ly - 3}
              textAnchor="middle"
              className="fill-gray-200 text-[11px] font-semibold"
            >
              {d.shortLabel}
            </text>
            <text
              x={lx}
              y={ly + 11}
              textAnchor="middle"
              className={locked ? 'fill-amber-400 text-[10px]' : 'fill-cyan-300 text-[10px] font-mono'}
            >
              {locked ? 'PRO 🔒' : `Top ${(100 - d.percentile).toFixed(0)}%`}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function HexagonRadarView({ profile, onJumpToWorkoutsByTags, onOpenPro }: HexagonRadarViewProps) {
  const [gender, setGender] = useState<'ALL' | 'M' | 'F'>(profile.gender);
  const [weightBand, setWeightBand] = useState<'ALL' | '<55' | '55-65' | '65-75' | '75+'>('ALL');
  const [ageGroup, setAgeGroup] = useState<'ALL' | '18-29' | '30-39' | '40-49' | '50+'>('ALL');
  const [province, setProvince] = useState<string>('全国');
  const [report, setReport] = useState<HexagonReport | null>(null);
  const [aiAdvice, setAiAdvice] = useState<string>('');
  const [aiModel, setAiModel] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadingAi, setLoadingAi] = useState(false);
  const [posterFormat, setPosterFormat] = useState<'xhs' | 'wechat' | 'strava'>('xhs');
  const [exporting, setExporting] = useState(false);
  const posterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiClient
      .getHexagonReport({ gender, weightBand, ageGroup, province }, false)
      .then((res) => {
        if (active) setReport(res.report);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [gender, weightBand, ageGroup, province, profile.membership, profile.ftp, profile.weightKg]);

  const handleAskAiDiagnosis = async () => {
    if (report?.lockedForFree) {
      onOpenPro();
      return;
    }
    setLoadingAi(true);
    try {
      const res = await apiClient.getHexagonReport({ gender, weightBand, ageGroup, province }, true);
      setReport(res.report);
      setAiAdvice(res.aiAdvice || '');
      setAiModel(res.aiModel || '');
    } finally {
      setLoadingAi(false);
    }
  };

  const handleExportPoster = async () => {
    if (report?.lockedForFree) {
      onOpenPro();
      return;
    }
    if (!posterRef.current) return;
    setExporting(true);
    try {
      const dataUrl = await toPng(posterRef.current, { pixelRatio: 2, backgroundColor: '#030712' });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `CyclingHub_六边形能力卡_${posterFormat}.png`;
      a.click();
    } finally {
      setExporting(false);
    }
  };

  if (loading && !report) {
    return <div className="py-16 text-center text-gray-400 text-sm">正在计算连续时间窗六边形能力模型...</div>;
  }
  if (!report) return null;

  const isLocked = report.lockedForFree;

  const posterAspectClass =
    posterFormat === 'xhs'
      ? 'max-w-[340px] aspect-[3/4]'
      : posterFormat === 'wechat'
        ? 'max-w-[360px] aspect-square'
        : 'max-w-[520px] aspect-[16/9]';

  return (
    <div className="space-y-6">
      {/* Header + Cohort Filter Bar */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/80 p-5 space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                PRO 核心功能 1
              </span>
              <span className="text-xs text-gray-400">基于连续时间窗 CP 曲线 · 非 Strava 合规全国基准池</span>
            </div>
            <h2 className="text-xl font-bold text-white mt-1.5">六边形骑行能力图 × 全国骑友对比</h2>
          </div>

          {isLocked && (
            <button
              type="button"
              onClick={onOpenPro}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-gray-950 font-semibold text-xs transition-colors"
            >
              解锁完整 6 维雷达 + 全国精准排位
            </button>
          )}
        </div>

        {/* Filter Controls */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-gray-500 mb-1">性别分组</label>
            <select
              value={gender}
              onChange={(e) => setGender(e.target.value as any)}
              className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
            >
              <option value="ALL">全性别</option>
              <option value="M">男子组</option>
              <option value="F">女子组</option>
            </select>
          </div>
          <div>
            <label className="block text-gray-500 mb-1">体重段</label>
            <select
              value={weightBand}
              onChange={(e) => setWeightBand(e.target.value as any)}
              className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
            >
              <option value="ALL">全量级</option>
              <option value="<55">&lt; 55 kg</option>
              <option value="55-65">55–65 kg</option>
              <option value="65-75">65–75 kg</option>
              <option value="75+">75+ kg</option>
            </select>
          </div>
          <div>
            <label className="block text-gray-500 mb-1">年龄组</label>
            <select
              value={ageGroup}
              onChange={(e) => setAgeGroup(e.target.value as any)}
              className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
            >
              <option value="ALL">全年龄段</option>
              <option value="18-29">18–29 岁</option>
              <option value="30-39">30–39 岁</option>
              <option value="40-49">40–49 岁</option>
              <option value="50+">50+ 岁</option>
            </select>
          </div>
          <div>
            <label className="block text-gray-500 mb-1">地区</label>
            <select
              value={province}
              onChange={(e) => setProvince(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
            >
              {PROVINCES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Main Radar + Breakdown Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Radar & Archetype */}
        <div className="lg:col-span-5 rounded-2xl border border-gray-800 bg-gray-900/80 p-5 flex flex-col justify-between space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs text-gray-400">骑手画像</div>
              <div className="text-xl font-bold text-white mt-0.5">
                {isLocked ? '山地 / 耐力潜力型（Pro 查看完整）' : report.riderType}
              </div>
              <div className="text-xs text-cyan-400">{report.cohortLabel}</div>
            </div>
            <div className="text-right">
              <div className="text-xs text-gray-400">综合战力超越</div>
              <div className="text-2xl font-black text-emerald-400">
                {isLocked
                  ? `${Math.max(10, Math.floor(report.overallPercentile / 10) * 10)}–${Math.min(95, Math.ceil(report.overallPercentile / 10) * 10)}%`
                  : `${report.overallPercentile}%`}
              </div>
              <div className="text-[11px] text-gray-500">虚线 = 同分群中位数 (50%)</div>
            </div>
          </div>

          <RadarSvg report={report} lockedForFree={isLocked} />

          <div className="p-3.5 rounded-xl bg-gray-950/70 border border-gray-800 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-amber-300 font-semibold">
                第一短板：{report.limiter.label}
              </span>
              <button
                type="button"
                onClick={() => onJumpToWorkoutsByTags(report.limiter.recommendedTags)}
                className="px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/40 font-medium"
              >
                一键去练补短板 →
              </button>
            </div>
            <p className="text-gray-400 leading-relaxed">{report.riderSummary}</p>
          </div>
        </div>

        {/* Right: 6 Dimension Cards + AI Diagnosis */}
        <div className="lg:col-span-7 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {report.dimensions.map((d) => {
              const dimLocked = isLocked && !FREE_VISIBLE_KEYS.has(d.key);
              const isLimiter = d.key === report.limiter.key;
              return (
                <div
                  key={d.key}
                  className={`p-4 rounded-xl border relative overflow-hidden ${
                    isLimiter && !dimLocked
                      ? 'bg-amber-950/20 border-amber-600/40'
                      : 'bg-gray-900/80 border-gray-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">{d.label}</span>
                    {isLimiter && (
                      <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-500/20 text-amber-300">
                        核心短板
                      </span>
                    )}
                  </div>

                  <div className={dimLocked ? 'blur-sm select-none pointer-events-none mt-2' : 'mt-2'}>
                    <div className="flex items-baseline justify-between">
                      <span className="text-xl font-bold text-cyan-300">
                        {d.rawValue} <span className="text-xs font-normal text-gray-400">{d.rawUnit}</span>
                      </span>
                      <span className="text-xs font-semibold text-emerald-400">
                        超越全国 {d.percentile}%
                      </span>
                    </div>
                    <div className="mt-2 h-2 rounded-full bg-gray-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-emerald-400"
                        style={{ width: `${d.percentile}%` }}
                      />
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-gray-500">
                      <span>置信度：{d.confidence === 'high' ? '高' : d.confidence === 'medium' ? '中' : '样本偏少'}</span>
                      <button
                        type="button"
                        onClick={() => onJumpToWorkoutsByTags(d.recommendedTags)}
                        className="text-cyan-400 hover:underline"
                      >
                        匹配专项课表 →
                      </button>
                    </div>
                    {d.note && <p className="text-[10px] text-gray-500 mt-1">{d.note}</p>}
                  </div>

                  {dimLocked && (
                    <div className="absolute inset-0 bg-gray-950/45 flex flex-col items-center justify-center p-3 text-center">
                      <span className="text-xs font-semibold text-amber-300">🔒 Pro 解锁此维精确百分位</span>
                      <button
                        type="button"
                        onClick={onOpenPro}
                        className="mt-1.5 px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-950 text-[11px] font-semibold"
                      >
                        立即解锁
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* StepFun AI Diagnosis Box */}
          <div className="p-4 rounded-2xl border border-cyan-500/30 bg-cyan-950/15 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-white">🤖 阶跃星辰 StepFun AI 教练深度诊断</span>
                {aiModel && (
                  <span className="px-2 py-0.5 text-[10px] rounded bg-cyan-500/20 text-cyan-300">
                    {aiModel}
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={loadingAi}
                onClick={handleAskAiDiagnosis}
                className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-gray-950 text-xs font-semibold disabled:opacity-50"
              >
                {loadingAi ? 'StepFun 分析中...' : isLocked ? '🔒 升级 Pro 生成诊断' : '生成 AI 补短板诊断'}
              </button>
            </div>
            {aiAdvice ? (
              <p className="text-xs text-gray-200 leading-relaxed whitespace-pre-line">{aiAdvice}</p>
            ) : (
              <p className="text-xs text-gray-400">
                点击按钮由国内 StepFun 大模型结合你的 6 维连续窗数据，给出未来 4 周针对性补短板策略。
              </p>
            )}
          </div>

          {/* Benchmark Model Transparency & Strava Compliance Wall */}
          <div className="p-3.5 rounded-xl bg-gray-900/60 border border-gray-800 text-[11px] text-gray-400 space-y-1">
            <div className="flex items-center gap-2 text-gray-300 font-medium">
              <span>🛡 透明基准模型 & Strava 合规隔离墙</span>
              <span className="px-1.5 py-0.5 rounded bg-emerald-950/70 text-emerald-300 border border-emerald-700/40">
                先验 {report.benchmarkMeta.priorWeightPct}% / 真实非 Strava 样本 {report.benchmarkMeta.empiricalSampleN} 人
              </span>
            </div>
            <p>{report.benchmarkMeta.transparencyNote}</p>
          </div>
        </div>
      </div>

      {/* Shareable Poster Card Generator (Xiaohongshu 3:4 / WeChat 1:1 / Strava 16:9) */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/80 p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h3 className="text-base font-bold text-white">高颜值晒图卡片工坊（小红书 / 微信朋友圈 / Strava）</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              一键导出 2x 高清 PNG，展示你的六边形雷达与全国排位
            </p>
          </div>
          <div className="flex items-center gap-2">
            {(
              [
                ['xhs', '小红书 3:4'],
                ['wechat', '微信 1:1'],
                ['strava', 'Strava 16:9'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setPosterFormat(k)}
                className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                  posterFormat === k
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-gray-800 border-gray-700 text-gray-400'
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportPoster}
              className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-gray-950 text-xs font-semibold disabled:opacity-50"
            >
              {exporting ? '导出中...' : isLocked ? '🔒 Pro 导出无水印 PNG' : '下载高清晒图 PNG'}
            </button>
          </div>
        </div>

        <div className="flex justify-center py-2">
          <div
            ref={posterRef}
            className={`w-full ${posterAspectClass} rounded-2xl border border-cyan-500/40 bg-gradient-to-br from-slate-950 via-gray-900 to-cyan-950 p-5 flex flex-col justify-between shadow-2xl overflow-hidden`}
          >
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[10px] uppercase tracking-widest text-cyan-400 font-semibold">
                  CYCLINGHUB × AI COACH
                </div>
                <div className="text-lg font-black text-white mt-0.5">
                  {profile.nickname} · {isLocked ? '骑行潜力画像' : report.riderType}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[10px] text-gray-400">{report.cohortLabel}</div>
                <div className="text-lg font-black text-emerald-400">
                  超越 {isLocked ? 'XX%' : `${report.overallPercentile}%`}
                </div>
              </div>
            </div>

            <div className={posterFormat === 'strava' ? 'grid grid-cols-2 items-center gap-3' : ''}>
              <div className={posterFormat === 'strava' ? 'max-w-[200px] mx-auto' : 'max-w-[240px] mx-auto'}>
                <RadarSvg report={report} lockedForFree={isLocked} />
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-center text-[10px]">
                {report.dimensions.map((d) => {
                  const dimLocked = isLocked && !FREE_VISIBLE_KEYS.has(d.key);
                  return (
                    <div key={d.key} className="p-1.5 rounded-lg bg-black/35 border border-white/10">
                      <div className="text-gray-400">{d.shortLabel}</div>
                      <div className="text-white font-bold mt-0.5">
                        {dimLocked ? 'PRO' : `${d.rawValue}${d.rawUnit === 'W/kg' ? '' : ''}`}
                      </div>
                      <div className="text-emerald-400">
                        {dimLocked ? '🔒' : `前${Math.max(1, Math.round(100 - d.percentile))}%`}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between text-[10px] text-gray-400 pt-2 border-t border-white/10">
              <span>FTP {profile.ftp}W · {(profile.ftp / Math.max(40, profile.weightKg)).toFixed(2)} W/kg</span>
              <span className="text-cyan-300">cyclinghub.cn · 连续时间窗功率雷达</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
