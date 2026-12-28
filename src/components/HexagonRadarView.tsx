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
const FREE_VISIBLE_KEYS: Set<HexagonDimensionKey> = new Set(['threshold', 'durability']);

function EditorialRadarSvg({
  report,
  lockedForFree,
  darkPoster = false,
}: {
  report: HexagonReport;
  lockedForFree: boolean;
  darkPoster?: boolean;
}) {
  const cx = 160;
  const cy = 155;
  const radius = 104;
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

  const gridStroke = darkPoster ? '#2A2D34' : '#E5E4DF';
  const medianStroke = darkPoster ? '#6B7280' : '#B8B6AE';
  const accentStroke = darkPoster ? '#C9F24D' : '#D94E1F';
  const accentFill = darkPoster ? 'rgba(201, 242, 77, 0.16)' : 'rgba(217, 78, 31, 0.12)';
  const labelFill = darkPoster ? '#E5E7EB' : '#111214';
  const subLabelFill = darkPoster ? '#9CA3AF' : '#8C9099';

  return (
    <svg viewBox="0 0 320 310" className="w-full max-w-[340px] mx-auto select-none">
      {ringPolygons.map((points, idx) => (
        <polygon
          key={idx}
          points={points}
          fill="none"
          stroke={gridStroke}
          strokeWidth={idx === 3 ? 1.1 : 0.8}
        />
      ))}

      {angles.map((_, i) => {
        const [x, y] = pt(radius, i);
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke={gridStroke} strokeWidth={0.8} />;
      })}

      {/* National median dashed reference */}
      <polygon
        points={medianPoly}
        fill="none"
        stroke={medianStroke}
        strokeDasharray="3.5 3"
        strokeWidth={1.1}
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
        const [lx, ly] = pt(radius + 24, i);
        return (
          <g key={d.key}>
            <circle
              cx={vx}
              cy={vy}
              r={3.5}
              fill={locked ? medianStroke : accentStroke}
              stroke={darkPoster ? '#0B0C0E' : '#FFFFFF'}
              strokeWidth={1.5}
            />
            <text x={lx} y={ly - 2} textAnchor="middle" fill={labelFill} fontSize="11.5" fontWeight="600">
              {d.shortLabel}
            </text>
            <text x={lx} y={ly + 11} textAnchor="middle" fill={locked ? '#D94E1F' : subLabelFill} fontSize="9.5">
              {locked ? 'PRO' : `Top ${Math.max(1, Math.round(100 - d.percentile))}%`}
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
  const [posterTheme, setPosterTheme] = useState<'light' | 'dark'>('light');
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
      const dataUrl = await toPng(posterRef.current, {
        pixelRatio: 2,
        backgroundColor: posterTheme === 'dark' ? '#0B0C0E' : '#F6F6F3',
      });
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
  const posterAspectClass =
    posterFormat === 'xhs'
      ? 'max-w-[340px] aspect-[3/4]'
      : posterFormat === 'wechat'
        ? 'max-w-[360px] aspect-square'
        : 'max-w-[520px] aspect-[16/9]';

  return (
    <div className="space-y-6">
      {/* Quiet Top Filter Strip */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap text-xs">
          <span className="text-[#8C9099] mr-1">对标人群</span>
          <select
            value={gender}
            onChange={(e) => setGender(e.target.value as any)}
            className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            <option value="ALL">全性别</option>
            <option value="M">男子组</option>
            <option value="F">女子组</option>
          </select>
          <select
            value={weightBand}
            onChange={(e) => setWeightBand(e.target.value as any)}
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
            onChange={(e) => setAgeGroup(e.target.value as any)}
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
            onChange={(e) => setProvince(e.target.value)}
            className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            {PROVINCES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        {isLocked && (
          <button
            type="button"
            onClick={onOpenPro}
            className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium transition-colors shrink-0"
          >
            升级 Pro 解锁全部 6 维与精准分位
          </button>
        )}
      </section>

      {/* Main 2-Column Swiss Editorial Layout (matching Scheme B mockup) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Pure White Hexagon Radar Card */}
        <div className="lg:col-span-6 bg-white border border-[#E5E4DF] rounded-2xl p-6 flex flex-col justify-between space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="font-editorial text-2xl sm:text-[26px] font-bold text-[#111214]">
                {isLocked ? '山地 / 耐力潜力型' : report.riderType}
              </h1>
              <p className="text-xs text-[#8C9099] mt-1">
                超越 {report.cohortLabel} 同组骑友
              </p>
            </div>
            <div className="text-right">
              <div className="text-4xl font-bold text-[#111214] num-tabular leading-none">
                {isLocked
                  ? `${Math.max(10, Math.floor(report.overallPercentile / 10) * 10)}–${Math.min(95, Math.ceil(report.overallPercentile / 10) * 10)}%`
                  : `${report.overallPercentile}%`}
              </div>
              <div className="text-[11px] text-[#8C9099] mt-1.5">虚线 = 分群中位数</div>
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
                          onClick={onOpenPro}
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

          {/* StepFun AI Editorial Diagnosis */}
          <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 border-l-2 border-l-[#D94E1F] space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-[#111214]">AI 教练补短板诊断</span>
                <span className="text-[11px] text-[#8C9099]">
                  {aiModel || 'StepFun 阶跃星辰'}
                </span>
              </div>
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
              {aiAdvice || '点击「生成深度诊断」，由国内 StepFun 大模型结合 6 维连续窗数据输出未来 4 周补强方案。'}
            </p>
          </div>

          {/* Benchmark Transparency Footer */}
          <div className="px-4 py-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[11px] text-[#5E626B] leading-relaxed">
            <strong className="text-[#111214]">透明基准与合规隔离：</strong>
            先验权重 {report.benchmarkMeta.priorWeightPct}% / 真实非 Strava 样本 {report.benchmarkMeta.empiricalSampleN} 人。
            {report.benchmarkMeta.transparencyNote}
          </div>
        </div>
      </div>

      {/* Shareable Card Studio */}
      <section className="bg-white border border-[#E5E4DF] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h3 className="font-editorial text-lg font-semibold text-[#111214]">晒图卡片导出（小红书 / 微信 / Strava）</h3>
            <p className="text-xs text-[#8C9099] mt-0.5">支持极简纸白与暗黑碳纤双版式，一键导出 2x 高清 PNG</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex rounded-lg border border-[#E5E4DF] p-0.5 bg-[#FAF9F6] text-xs">
              <button
                type="button"
                onClick={() => setPosterTheme('light')}
                className={`px-2.5 py-1 rounded-md ${
                  posterTheme === 'light' ? 'bg-white text-[#111214] font-medium shadow-xs' : 'text-[#8C9099]'
                }`}
              >
                纸白版
              </button>
              <button
                type="button"
                onClick={() => setPosterTheme('dark')}
                className={`px-2.5 py-1 rounded-md ${
                  posterTheme === 'dark' ? 'bg-[#111214] text-white font-medium' : 'text-[#8C9099]'
                }`}
              >
                碳黑版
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
                onClick={() => setPosterFormat(k)}
                className={`px-2.5 py-1.5 rounded-lg text-xs border num-tabular ${
                  posterFormat === k
                    ? 'bg-[#111214] border-[#111214] text-white font-medium'
                    : 'bg-white border-[#E5E4DF] text-[#5E626B]'
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportPoster}
              className="px-4 py-1.5 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium disabled:opacity-50"
            >
              {exporting ? '导出中…' : isLocked ? 'Pro 导出高清 PNG' : '导出高清 PNG'}
            </button>
          </div>
        </div>

        <div className="flex justify-center py-2">
          <div
            ref={posterRef}
            className={`w-full ${posterAspectClass} rounded-2xl border p-6 flex flex-col justify-between overflow-hidden ${
              posterTheme === 'dark'
                ? 'bg-[#0B0C0E] border-[#23262D] text-[#F3F4F6]'
                : 'bg-[#F6F6F3] border-[#E5E4DF] text-[#111214]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className={`text-[10px] uppercase tracking-[0.16em] font-semibold ${posterTheme === 'dark' ? 'text-[#C9F24D]' : 'text-[#D94E1F]'}`}>
                  CYCLINGHUB
                </div>
                <div className="font-editorial text-lg font-bold mt-0.5">
                  {profile.nickname} · {isLocked ? '骑行潜力画像' : report.riderType}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[10px] opacity-60">{report.cohortLabel}</div>
                <div className="text-xl font-bold num-tabular">
                  {isLocked ? 'Top XX%' : `${report.overallPercentile}%`}
                </div>
              </div>
            </div>

            <div className={posterFormat === 'strava' ? 'grid grid-cols-2 items-center gap-3' : ''}>
              <div className={posterFormat === 'strava' ? 'max-w-[195px] mx-auto' : 'max-w-[230px] mx-auto'}>
                <EditorialRadarSvg report={report} lockedForFree={isLocked} darkPoster={posterTheme === 'dark'} />
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-center text-[10px] num-tabular">
                {report.dimensions.map((d) => {
                  const dimLocked = isLocked && !FREE_VISIBLE_KEYS.has(d.key);
                  return (
                    <div
                      key={d.key}
                      className={`p-2 rounded-lg border ${
                        posterTheme === 'dark'
                          ? 'bg-[#14161A] border-[#23262D]'
                          : 'bg-white border-[#E5E4DF]'
                      }`}
                    >
                      <div className="opacity-60">{d.shortLabel}</div>
                      <div className="font-bold mt-0.5">{dimLocked ? 'PRO' : d.rawValue}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between text-[10px] opacity-60 pt-2 border-t border-current/10 num-tabular">
              <span>
                FTP {profile.ftp}W · {(profile.ftp / Math.max(40, profile.weightKg)).toFixed(2)} W/kg
              </span>
              <span>cyclinghub.cn</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
