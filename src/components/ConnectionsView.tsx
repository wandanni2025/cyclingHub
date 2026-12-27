import { useEffect, useState } from 'react';
import { apiClient, type ClientAppState } from '../services/apiClient';
import type { StravaWritebackSettings } from '../types';

interface ConnectionsViewProps {
  appState: ClientAppState;
  icuOauth: {
    connected: boolean;
    athlete: { id: string; name: string; ftp?: number } | null;
    connect: () => void;
    disconnect: () => void;
    error: string | null;
  };
  onStateRefresh: () => void;
  onOpenPro: () => void;
}

const PLATFORM_MATRIX = [
  {
    name: 'Garmin 国际版 (connect.garmin.com)',
    phase1: '✅ 经 Intervals.icu 原生双向同步（活动 + HRV/睡眠 + 结构化课表）',
    phase2: 'Garmin Connect Developer Program (Starter 免费层直连)',
    guide: '在 Intervals.icu Settings → Connections 勾选 Garmin Connect（下载活动 + 上传计划课表）即可。',
    badge: 'Phase 1 已打通',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  {
    name: 'Garmin 国行版 (connect.garmin.cn)',
    phase1: '⚠️ 国行服务器物理隔离：使用下方「.FIT 拖拽上传」读取功率，课表「导出 .fit」放入码表 NewFiles 目录',
    phase2: '持续关注 Garmin 中国区合规合作通道（严禁使用易封号 Cookie 爬虫）',
    guide: '在 connect.garmin.cn 活动页点击「导出原始文件 (.fit)」拖入下方即可 100% 无损分析并纳入全国基准。',
    badge: '国行专属桥接',
    badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  },
  {
    name: 'COROS 高驰',
    phase1: '✅ 经 Intervals.icu 原生双向同步（活动拉取 + 课表/计划推送至高驰 App）',
    phase2: '申请 COROS Partner API（OAuth2 + Webhook + 课表直推）',
    guide: '在 Intervals.icu Settings 绑定高驰账号并开启“上传计划训练”。',
    badge: 'Phase 1 已打通',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  {
    name: 'Zwift 骑行台',
    phase1: '✅ 经 Intervals.icu 原生 %FTP 双向同步（自动出现在 Zwift 课表栏）+ 一键导出 .zwo 兜底',
    phase2: '持续保持原生 workout_doc %FTP 契约，避免绝对瓦数漂移',
    guide: '严禁使用 .erg 推送！本平台默认原生 %FTP 写入 ICU，自动对齐 Zwift 内置 FTP。',
    badge: 'Phase 1 已打通',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  {
    name: 'Wahoo ELEMNT',
    phase1: '✅ 经 Intervals.icu 原生双向同步 + .fit 导出兜底',
    phase2: '首个优先直连：Wahoo Cloud API (OAuth2 + PKCE Plans API)',
    guide: '在 Intervals.icu 授权 Wahoo，课表自动同步至 ELEMNT BOLT / ROAM。',
    badge: 'Phase 1 已打通',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  {
    name: '国内码表（迈金/顽鹿 · iGPSPORT · 黑鸟 · 行者）',
    phase1: '✅ 支持 .fit 功率流无损上传分析 + 导出 .fit/.zwo 导入顽鹿/码表',
    phase2: '商务对接迈金 / iGPSPORT / 行者开放平台 API',
    guide: '上传 .fit 文件属于非 Strava 合规源，自动计算连续 CP 与室外做功块并可参与全国百分位对比。',
    badge: 'FIT 桥接可用',
    badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  },
];

export function ConnectionsView({ appState, icuOauth, onStateRefresh, onOpenPro }: ConnectionsViewProps) {
  const [settings, setSettings] = useState<StravaWritebackSettings>(appState.stravaWritebackSettings);
  const [sampleUserNote, setSampleUserNote] = useState('今天和车友一起拉石门山，后半程差点抽筋但顶住了！📸');
  const [selectedActivityId, setSelectedActivityId] = useState(appState.activities[0]?.id || '');
  const [previewText, setPreviewText] = useState('');
  const [previewHash, setPreviewHash] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [uploadingFit, setUploadingFit] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isPro = appState.profile.membership === 'pro' || appState.profile.membership === 'pro_race';

  useEffect(() => {
    setSettings(appState.stravaWritebackSettings);
  }, [appState.stravaWritebackSettings]);

  const saveWritebackSetting = async (patch: Partial<StravaWritebackSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    await apiClient.updateWritebackSettings(patch);
    onStateRefresh();
  };

  const runPreview = async () => {
    setPreviewBusy(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.previewStravaWriteback(selectedActivityId, sampleUserNote);
      setPreviewText(res.mergedDescription);
      setPreviewHash(res.payloadHash);
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setPreviewBusy(false);
    }
  };

  useEffect(() => {
    if (selectedActivityId) {
      runPreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedActivityId, settings.template, settings.position, settings.includeSignature, settings.includeShareLink]);

  const handleStravaConnect = () => {
    const clientId = (import.meta as any).env?.VITE_STRAVA_CLIENT_ID;
    if (!clientId) {
      setStatusMsg({
        type: 'err',
        text: '请先在 .env 配置 VITE_STRAVA_CLIENT_ID 与服务端 STRAVA_CLIENT_SECRET（下方仍可免费体验 Riduck 回写实时预览与幂等防覆盖测试）。',
      });
      return;
    }
    const redirectUri = `${window.location.origin}/oauth/strava/callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      approval_prompt: 'auto',
      scope: 'activity:read_all,activity:write',
    });
    window.location.href = `https://www.strava.com/oauth/authorize?${params.toString()}`;
  };

  const handleFitUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadingFit(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.uploadFitFile(file);
      onStateRefresh();
      setStatusMsg({
        type: 'ok',
        text: `✅ FIT 解析成功：「${res.activity.name}」· NP ${Math.round(res.activity.npWatts)}W · 识别 ${res.activity.workBlocks.length} 个做功块（非 Strava 合规源，已同步计入六边形与全国基准）`,
      });
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setUploadingFit(false);
    }
  };

  const rate = appState.stravaRateLimit;
  const ratePct = Math.min(100, Math.round((rate.shortUsage / Math.max(1, rate.shortLimit)) * 100));

  return (
    <div className="space-y-6">
      {statusMsg && (
        <div
          className={`p-3.5 rounded-xl text-xs ${
            statusMsg.type === 'ok'
              ? 'bg-emerald-950/70 border border-emerald-700/50 text-emerald-200'
              : 'bg-amber-950/70 border border-amber-700/50 text-amber-200'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Primary OAuth Hubs: ICU + Strava */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Intervals.icu Hub */}
        <div className="rounded-2xl border border-emerald-500/30 bg-gray-900/80 p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-white">Intervals.icu（核心双向枢纽）</h3>
                <span className="px-2 py-0.5 text-[10px] rounded bg-emerald-500/20 text-emerald-300">免费 · 推荐首连</span>
              </div>
              <p className="text-xs text-gray-400 mt-1">
                连接一次即打通 Garmin 国际 / COROS 高驰 / Wahoo / Zwift 双向同步，支持原生 `%FTP` 课表与独立营养 `NOTE`。
              </p>
            </div>
            {icuOauth.connected ? (
              <button
                type="button"
                onClick={icuOauth.disconnect}
                className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-red-950 text-xs text-gray-300 hover:text-red-300 shrink-0"
              >
                断开连接
              </button>
            ) : (
              <button
                type="button"
                onClick={icuOauth.connect}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-gray-950 text-xs font-semibold shrink-0"
              >
                OAuth 连接 ICU
              </button>
            )}
          </div>
          <div className="text-xs text-gray-400">
            状态：
            {icuOauth.connected ? (
              <span className="text-emerald-400 font-medium">
                ✅ 已连接 {icuOauth.athlete?.name || appState.connections.icu.athleteName}（Token 加密存储于服务端 TokenVault）
              </span>
            ) : (
              <span className="text-gray-500">未连接（授权 scope: ACTIVITY:READ, CALENDAR:WRITE, WELLNESS:READ）</span>
            )}
          </div>
          {icuOauth.error && <div className="text-xs text-red-400">{icuOauth.error}</div>}
        </div>

        {/* Strava OAuth Hub */}
        <div className="rounded-2xl border border-orange-500/30 bg-gray-900/80 p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-white">Strava（Riduck 式自动回写引擎）</h3>
                <span className="px-2 py-0.5 text-[10px] rounded bg-orange-500/20 text-orange-300">免费增长飞轮</span>
              </div>
              <p className="text-xs text-gray-400 mt-1">
                OAuth `activity:read_all + activity:write` + Webhook，骑完自动回写结构化功率摘要，绝不覆盖用户原文本。
              </p>
            </div>
            {appState.connections.strava.connected ? (
              <button
                type="button"
                onClick={async () => {
                  await apiClient.disconnectStrava();
                  onStateRefresh();
                }}
                className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-red-950 text-xs text-gray-300 hover:text-red-300 shrink-0"
              >
                断开连接
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStravaConnect}
                className="px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-gray-950 text-xs font-semibold shrink-0"
              >
                OAuth 连接 Strava
              </button>
            )}
          </div>
          <div className="flex items-center justify-between text-xs text-gray-400">
            <span>
              限流保护：{rate.shortUsage}/{rate.shortLimit} (15m) · {rate.dailyUsage}/{rate.dailyLimit} (日)
            </span>
            <span className="text-[11px] text-rose-300/90">🛡 合规隔离：Strava 数据绝不进入全国榜单池</span>
          </div>
          <div className="h-1.5 rounded-full bg-gray-800 overflow-hidden">
            <div className="h-full bg-orange-500" style={{ width: `${ratePct}%` }} />
          </div>
        </div>
      </section>

      {/* Riduck-Style Strava Auto-Writeback Studio */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/80 p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h3 className="text-base font-bold text-white">⚡ Riduck 式 Strava Description 自动回写工作台（免费开放）</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              显式边界块原地替换 + SHA-256 幂等防死循环 + 尊重手动删除偏好，彻底解决 Riduck 覆盖原文本痛点
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-white cursor-pointer">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => saveWritebackSetting({ enabled: e.target.checked })}
              className="rounded bg-gray-800 border-gray-600 text-emerald-500"
            />
            启用骑行完成后自动回写
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Controls */}
          <div className="lg:col-span-5 space-y-3 text-xs">
            <div>
              <label className="block text-gray-400 mb-1">回写模板风格</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => saveWritebackSetting({ template: 'compact' })}
                  className={`py-2 px-3 rounded-lg border text-left ${
                    settings.template === 'compact'
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-gray-800 border-gray-700 text-gray-400'
                  }`}
                >
                  <div className="font-semibold">简洁版（免费）</div>
                  <div className="text-[10px] opacity-80">NP/IF/TSS + 峰值 + 2做功块</div>
                </button>
                <button
                  type="button"
                  onClick={() => saveWritebackSetting({ template: 'detailed' })}
                  className={`py-2 px-3 rounded-lg border text-left ${
                    settings.template === 'detailed'
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-gray-800 border-gray-700 text-gray-400'
                  }`}
                >
                  <div className="font-semibold">详细做功块 + AI 点评</div>
                  <div className="text-[10px] opacity-80">含 StepFun 教练短评与解耦</div>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-4 flex-wrap">
              <label className="inline-flex items-center gap-1.5 text-gray-300">
                <input
                  type="radio"
                  checked={settings.position === 'append'}
                  onChange={() => saveWritebackSetting({ position: 'append' })}
                />
                追加在原文本下方
              </label>
              <label className="inline-flex items-center gap-1.5 text-gray-300">
                <input
                  type="radio"
                  checked={settings.position === 'prepend'}
                  onChange={() => saveWritebackSetting({ position: 'prepend' })}
                />
                置于原文本上方
              </label>
            </div>

            <div className="flex items-center justify-between p-2.5 rounded-lg bg-gray-950/60 border border-gray-800">
              <span className="text-gray-300">携带轻量 CyclingHub 署名与能力卡入口</span>
              <input
                type="checkbox"
                checked={settings.includeSignature}
                onChange={(e) => {
                  if (!e.target.checked && !isPro) {
                    onOpenPro();
                    return;
                  }
                  saveWritebackSetting({ includeSignature: e.target.checked });
                }}
              />
            </div>

            <div>
              <label className="block text-gray-400 mb-1">模拟用户原本在 Strava 手写的骑行日记（验证绝不覆盖）</label>
              <textarea
                rows={2}
                value={sampleUserNote}
                onChange={(e) => setSampleUserNote(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                value={selectedActivityId}
                onChange={(e) => setSelectedActivityId(e.target.value)}
                className="flex-1 px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
              >
                {appState.activities.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.date} · {a.name.slice(0, 26)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={previewBusy}
                onClick={runPreview}
                className="px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-gray-950 font-semibold shrink-0"
              >
                {previewBusy ? '生成中...' : '刷新回写预览'}
              </button>
            </div>
          </div>

          {/* Live Merged Strava Description Preview */}
          <div className="lg:col-span-7 flex flex-col">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="text-gray-400">Strava 活动 Description 实时无损合并预览</span>
              {previewHash && (
                <span className="font-mono text-[10px] text-emerald-400">幂等 Hash: {previewHash}</span>
              )}
            </div>
            <pre className="flex-1 p-4 rounded-xl bg-gray-950 border border-gray-800 text-xs text-gray-200 whitespace-pre-wrap leading-relaxed font-sans">
              {previewText || '点击「刷新回写预览」查看效果...'}
            </pre>
          </div>
        </div>
      </section>

      {/* Real Binary .FIT File Uploader (Garmin CN / 国内码表) */}
      <section className="rounded-2xl border border-dashed border-cyan-500/40 bg-cyan-950/10 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-bold text-white">📁 上传原始 `.fit` 骑行记录（Garmin 国行 / 迈金 / iGPSPORT / 高驰通用）</h3>
          <p className="text-xs text-gray-400 mt-1">
            后端实时解析 1Hz 功率、心率、踏频、海拔流 → 计算严格连续窗 CP1–CP60 与室外做功块 → 作为非 Strava 合规数据直接更新六边形与全国基准。
          </p>
        </div>
        <label className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-gray-950 text-xs font-bold cursor-pointer shrink-0 text-center">
          {uploadingFit ? '正在解析 FIT 功率流...' : '选择 .FIT 文件上传'}
          <input
            type="file"
            accept=".fit,.FIT"
            className="hidden"
            disabled={uploadingFit}
            onChange={(e) => handleFitUpload(e.target.files?.[0])}
          />
        </label>
      </section>

      {/* Multi-Platform Matrix */}
      <section className="space-y-3">
        <h3 className="text-base font-bold text-white">全生态平台连接矩阵（Phase 1 零阻塞可用 → Phase 2 官方直连）</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {PLATFORM_MATRIX.map((p) => (
            <div key={p.name} className="p-4 rounded-2xl bg-gray-900/80 border border-gray-800 space-y-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <h4 className="font-bold text-white">{p.name}</h4>
                <span className={`px-2 py-0.5 rounded text-[10px] border shrink-0 ${p.badgeClass}`}>
                  {p.badge}
                </span>
              </div>
              <div className="text-gray-300 leading-relaxed">
                <strong className="text-gray-400">Phase 1：</strong>
                {p.phase1}
              </div>
              <div className="text-gray-400 leading-relaxed">
                <strong className="text-gray-500">Phase 2：</strong>
                {p.phase2}
              </div>
              <div className="pt-1.5 border-t border-gray-800 text-[11px] text-cyan-300/90">
                💡 {p.guide}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
