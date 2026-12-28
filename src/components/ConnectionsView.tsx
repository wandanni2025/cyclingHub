import { useEffect, useState } from 'react';
import { apiClient, type ClientAppState } from '../services/apiClient';
import type { StravaWritebackSettings } from '../types';

interface ConnectionsViewProps {
  appState: ClientAppState;
  localDevAvailable?: boolean;
  stravaClientId?: string;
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
    phase1: '经 Intervals.icu 原生双向同步（活动 + HRV/睡眠 + 结构化课表）',
    phase2: 'Garmin Connect Developer Program (Starter 层直连)',
    guide: '在 Intervals.icu Settings → Connections 勾选 Garmin 活动下载与计划上传即可。',
    badge: 'Phase 1 已通',
    accent: false,
  },
  {
    name: 'Garmin 国行版 (connect.garmin.cn)',
    phase1: '国行服务器物理隔离：通过下方「.FIT 上传」读取功率，课表导出 .fit 放入 NewFiles 目录',
    phase2: '持续跟进 Garmin 中国区合规开放通道（不走易封号 Cookie 爬虫）',
    guide: '在 connect.garmin.cn 活动页点击「导出原始文件 (.fit)」拖入下方即可无损分析。',
    badge: '国行桥接',
    accent: true,
  },
  {
    name: 'COROS 高驰',
    phase1: '经 Intervals.icu 原生双向同步（活动拉取 + 课表推送至高驰 App）',
    phase2: '申请 COROS Partner API（OAuth2 + Webhook + 课表直推）',
    guide: '在 Intervals.icu 绑定高驰账号并勾选“上传计划训练”。',
    badge: 'Phase 1 已通',
    accent: false,
  },
  {
    name: 'Zwift 骑行台',
    phase1: '经 Intervals.icu 原生 %FTP 双向同步 + 一键导出 .zwo 兜底',
    phase2: '保持原生 workout_doc %FTP 契约，避免绝对瓦数漂移',
    guide: '本平台默认以 %FTP 写入 ICU，自动对齐 Zwift 内置 FTP。',
    badge: 'Phase 1 已通',
    accent: false,
  },
  {
    name: 'Wahoo ELEMNT',
    phase1: '经 Intervals.icu 原生双向同步 + .fit 导出兜底',
    phase2: '首个优先直连：Wahoo Cloud API (OAuth2 + PKCE Plans API)',
    guide: '在 Intervals.icu 授权 Wahoo，课表自动同步至 BOLT / ROAM。',
    badge: 'Phase 1 已通',
    accent: false,
  },
  {
    name: '国内码表（迈金 / iGPSPORT / 黑鸟 / 行者）',
    phase1: '支持 .fit 功率流无损上传分析 + 导出 .fit/.zwo 导入顽鹿与码表',
    phase2: '商务对接迈金 / iGPSPORT / 行者开放平台 API',
    guide: '上传 .fit 属于非 Strava 合规源，自动计入连续窗 CP 与全国对比基准。',
    badge: 'FIT 桥接',
    accent: false,
  },
];

export function ConnectionsView({ appState, localDevAvailable = false, stravaClientId, icuOauth, onStateRefresh, onOpenPro }: ConnectionsViewProps) {
  const [settings, setSettings] = useState<StravaWritebackSettings>(appState.stravaWritebackSettings);
  const [sampleUserNote, setSampleUserNote] = useState('今天和车友一起拉了一趟周末长坡，后半程顶住了。');
  const [selectedActivityId, setSelectedActivityId] = useState(appState.activities[0]?.id || '');
  const [previewText, setPreviewText] = useState('');
  const [previewHash, setPreviewHash] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [uploadingFit, setUploadingFit] = useState(false);
  const [syncingIcu, setSyncingIcu] = useState(false);
  const [syncingStrava, setSyncingStrava] = useState(false);
  const [syncingLocal, setSyncingLocal] = useState(false);
  const [showApiKeyBox, setShowApiKeyBox] = useState(false);
  const [icuApiKeyInput, setIcuApiKeyInput] = useState('');
  const [icuAthleteIdInput, setIcuAthleteIdInput] = useState('');
  const [bindEmailInput, setBindEmailInput] = useState('');
  const [bindPasswordInput, setBindPasswordInput] = useState('');
  const [savingAccount, setSavingAccount] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isPro = appState.profile.membership === 'pro' || appState.profile.membership === 'pro_race';

  useEffect(() => {
    setSettings(appState.stravaWritebackSettings);
  }, [appState.stravaWritebackSettings]);

  useEffect(() => {
    if (appState.activities.length > 0 && !appState.activities.some((a) => a.id === selectedActivityId)) {
      setSelectedActivityId(appState.activities[0].id);
    }
  }, [appState.activities, selectedActivityId]);

  const saveWritebackSetting = async (patch: Partial<StravaWritebackSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    await apiClient.updateWritebackSettings(patch);
    onStateRefresh();
  };

  const runPreview = async () => {
    if (!selectedActivityId || appState.activities.length === 0) {
      setPreviewText('');
      setPreviewHash('');
      return;
    }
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
    if (selectedActivityId) runPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedActivityId, settings.template, settings.position, settings.includeSignature, settings.includeShareLink]);

  const handleStravaConnect = () => {
    const clientId = stravaClientId || (import.meta as any).env?.VITE_STRAVA_CLIENT_ID;
    if (!clientId) {
      setStatusMsg({
        type: 'err',
        text: '请先在 .env 配置 STRAVA_CLIENT_ID 与服务端 STRAVA_CLIENT_SECRET。',
      });
      return;
    }
    sessionStorage.setItem('chub_oauth_return_to', '/connections');
    const redirectUri = `${window.location.origin}/oauth/strava/callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      approval_prompt: 'auto',
      scope: 'profile:read_all,activity:read_all,activity:write',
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
        text: `FIT 解析完成：「${res.activity.name}」· NP ${Math.round(res.activity.npWatts)}W · 识别 ${res.activity.workBlocks.length} 个做功块（非 Strava 合规源，已同步更新六边形与全国基准）`,
      });
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setUploadingFit(false);
    }
  };

  const handleConnectIcuKey = async () => {
    if (!icuApiKeyInput.trim()) return;
    setSyncingIcu(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.connectIcuKey(icuApiKeyInput.trim(), icuAthleteIdInput.trim() || undefined);
      setIcuApiKeyInput('');
      setShowApiKeyBox(false);
      onStateRefresh();
      setStatusMsg({
        type: 'ok',
        text: `Intervals.icu 已连接（${res.athleteName} · FTP ${res.ftp}W · 体重 ${res.weightKg}kg），已同步 ${res.sync.fetched} 场近 90 天骑行（解析 ${res.sync.streamFetched} 场 1Hz 功率流）`,
      });
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setSyncingIcu(false);
    }
  };

  const handleSyncIcu = async () => {
    setSyncingIcu(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.syncIcuActivities(90);
      onStateRefresh();
      setStatusMsg({
        type: 'ok',
        text: `Intervals.icu 同步完成：拉取 ${res.sync.fetched} 场骑行（解析 ${res.sync.streamFetched} 场 1Hz 功率流，当前共 ${res.sync.totalReal} 场真实记录）`,
      });
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setSyncingIcu(false);
    }
  };

  const handleSyncStrava = async () => {
    setSyncingStrava(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.syncStravaActivities(90);
      onStateRefresh();
      setStatusMsg({
        type: 'ok',
        text: `Strava 同步完成：拉取 ${res.sync.fetched} 场骑行（解析 ${res.sync.streamFetched} 场 1Hz 功率流，当前共 ${res.sync.totalReal} 场真实记录）`,
      });
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setSyncingStrava(false);
    }
  };

  const handleLocalDevSync = async () => {
    setSyncingLocal(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.syncLocalDevCredentials();
      onStateRefresh();
      const parts: string[] = [];
      if (res.results.icu?.connected) {
        parts.push(`ICU 已同步 ${res.results.icu.fetched} 场（${res.results.icu.streamFetched} 场功率流）`);
      } else if (res.results.icu?.error) {
        parts.push(`ICU：${res.results.icu.error}`);
      }
      if (res.results.strava?.connected) {
        parts.push(`Strava 已同步 ${res.results.strava.fetched} 场（${res.results.strava.streamFetched} 场功率流）`);
      } else if (res.results.strava?.error) {
        parts.push(`Strava：${res.results.strava.error}`);
      }
      setStatusMsg({ type: 'ok', text: `真实数据同步完成：${parts.join(' ｜ ')}` });
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setSyncingLocal(false);
    }
  };

  const rate = appState.stravaRateLimit;
  const ratePct = Math.min(100, Math.round((rate.shortUsage / Math.max(1, rate.shortLimit)) * 100));

  return (
    <div className="space-y-6">
      {localDevAvailable && (appState.isDemoData || !appState.connections.icu.connected || !appState.connections.strava.connected) && (
        <section className="bg-white border border-[#D94E1F]/35 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#111214]">检测到本机已配置的 Intervals.icu / Strava 凭据</h2>
            <p className="text-xs text-[#5E626B] mt-0.5">
              可一键在服务端安全读取并拉取你最近 90 天真实骑行活动与 1Hz 功率流（自动替换所有示例数据，凭据绝不暴露到浏览器）。
            </p>
          </div>
          <button
            type="button"
            disabled={syncingLocal}
            onClick={handleLocalDevSync}
            className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium shrink-0 disabled:opacity-50"
          >
            {syncingLocal ? '正在同步 90 天真实数据…' : '一键同步我的真实数据'}
          </button>
        </section>
      )}

      {statusMsg && (
        <div
          className={`p-3.5 rounded-xl text-xs border ${
            statusMsg.type === 'ok'
              ? 'bg-white border-[#D0CEC7] text-[#111214]'
              : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Primary Hubs: ICU + Strava */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-[#111214] tracking-tight">Intervals.icu</h2>
                <span className="px-2 py-0.5 text-[10px] rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[#5E626B]">
                  双向核心枢纽 · 免费
                </span>
              </div>
              <p className="text-xs text-[#5E626B] mt-1 leading-relaxed">
                一次授权即可覆盖 Garmin 国际、COROS 高驰、Wahoo、Zwift 双向同步，原生 `%FTP` 课表与独立营养 `NOTE`。
              </p>
            </div>
            {icuOauth.connected || appState.connections.icu.connected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={syncingIcu}
                  onClick={handleSyncIcu}
                  className="px-3 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium disabled:opacity-50"
                >
                  {syncingIcu ? '同步中…' : '同步 90 天骑行'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await icuOauth.disconnect();
                    onStateRefresh();
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#5E626B]"
                >
                  断开
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowApiKeyBox((v) => !v)}
                  className="px-3 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#111214] font-medium"
                >
                  API Key 连接
                </button>
                <button
                  type="button"
                  onClick={icuOauth.connect}
                  className="px-3.5 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium"
                >
                  OAuth 连接
                </button>
              </div>
            )}
          </div>
          {showApiKeyBox && !(icuOauth.connected || appState.connections.icu.connected) && (
            <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2 text-xs">
              <div className="text-[#5E626B]">
                在 Intervals.icu → Settings → Developer Settings 复制个人 API Key（加密存入后端 TokenVault）：
              </div>
              <div className="flex gap-2 flex-wrap">
                <input
                  type="password"
                  value={icuApiKeyInput}
                  onChange={(e) => setIcuApiKeyInput(e.target.value)}
                  placeholder="输入 Intervals.icu API Key"
                  className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214]"
                />
                <input
                  type="text"
                  value={icuAthleteIdInput}
                  onChange={(e) => setIcuAthleteIdInput(e.target.value)}
                  placeholder="Athlete ID（选填，如 i78108）"
                  className="w-40 px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214]"
                />
                <button
                  type="button"
                  disabled={syncingIcu || !icuApiKeyInput.trim()}
                  onClick={handleConnectIcuKey}
                  className="px-3.5 py-1.5 rounded-lg bg-[#111214] text-white font-medium disabled:opacity-50"
                >
                  {syncingIcu ? '验证同步中…' : '验证并同步'}
                </button>
              </div>
            </div>
          )}
          <div className="text-xs text-[#8C9099] pt-2 border-t border-[#F1F0EB]">
            状态：
            {icuOauth.connected || appState.connections.icu.connected ? (
              <span className="text-[#111214] font-medium">
                已连接 {icuOauth.athlete?.name || appState.connections.icu.athleteName}
                {appState.connections.icu.authType === 'api_key' ? '（API Key · 服务端加密托管）' : '（OAuth · 服务端加密托管）'}
              </span>
            ) : (
              <span>未连接 · 支持 OAuth 或个人 API Key</span>
            )}
          </div>
          {icuOauth.error && <div className="text-xs text-[#D94E1F]">{icuOauth.error}</div>}
        </div>

        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-[#111214] tracking-tight">Strava</h2>
                <span className="px-2 py-0.5 text-[10px] rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[#5E626B]">
                  骑行数据源 · 免费
                </span>
              </div>
              <p className="text-xs text-[#5E626B] mt-1 leading-relaxed">
                拉取骑行活动与 1Hz 功率流；如需骑完自动生成 Riduck 风格活动简介，在下方设置中选好模板开启即可。
              </p>
            </div>
            {appState.connections.strava.connected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={syncingStrava}
                  onClick={handleSyncStrava}
                  className="px-3 py-1.5 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium disabled:opacity-50"
                >
                  {syncingStrava ? '同步中…' : '同步 90 天骑行'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await apiClient.disconnectStrava();
                    onStateRefresh();
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#5E626B]"
                >
                  断开
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleStravaConnect}
                className="px-4 py-1.5 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium shrink-0"
              >
                OAuth 连接
              </button>
            )}
          </div>
          <div className="pt-2 border-t border-[#F1F0EB] space-y-1.5">
            {appState.connections.strava.connected && (
              <div className="text-xs text-[#111214] font-medium">
                已连接：{appState.connections.strava.athleteName || 'Strava 骑友'}
              </div>
            )}
            <div className="flex items-center justify-between text-[11px] text-[#8C9099] num-tabular">
              <span>
                限流配额 {rate.shortUsage}/{rate.shortLimit} (15m) · {rate.dailyUsage}/{rate.dailyLimit} (日)
              </span>
              <span>Strava 来源严禁进入全国榜单池</span>
            </div>
            <div className="h-1 rounded-full bg-[#EFECE6] overflow-hidden">
              <div className="h-full bg-[#111214]" style={{ width: `${ratePct}%` }} />
            </div>
          </div>
        </div>
      </section>

      {/* Riduck-style Auto Description Settings */}
      <section className="bg-white border border-[#E5E4DF] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2 pb-3 border-b border-[#F1F0EB]">
          <div>
            <h3 className="text-base font-bold text-[#111214] tracking-tight">Strava 简介自动生成设置（Riduck 风格）</h3>
            <p className="text-xs text-[#8C9099] mt-0.5">
              选好模板并打开开关后，每次骑行结束自动写入 Strava 简介，不覆盖你的手写日记
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-[#111214] font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => saveWritebackSetting({ enabled: e.target.checked })}
              className="accent-[#111214]"
            />
            开启骑行后自动写入简介
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 space-y-3 text-xs">
            <div>
              <label className="block text-[#8C9099] mb-1.5">选择简介模板（4 套风格）</label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'compact', title: '极简指标', desc: 'NP/IF/TSS + 连续峰值，清爽不刷屏' },
                    { id: 'detailed', title: '详细 + AI 点评', desc: '完整指标 + 做功块 + AI 教练短评' },
                    { id: 'climb_blocks', title: '爬坡 / 拉扯战报', desc: '突出爬升、核心分段与后程保持' },
                    { id: 'social_minimal', title: '轻社交 / 打卡风', desc: '距离爬升 + 消耗换算，适合晒圈' },
                  ] as const
                ).map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => saveWritebackSetting({ template: tpl.id })}
                    className={`py-2.5 px-3 rounded-xl border text-left transition-colors ${
                      settings.template === tpl.id
                        ? 'bg-[#111214] border-[#111214] text-white'
                        : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B] hover:border-[#D0CEC7]'
                    }`}
                  >
                    <div className="font-semibold">{tpl.title}</div>
                    <div className="text-[10px] opacity-75 mt-0.5 leading-snug">{tpl.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-4 text-[#5E626B]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  checked={settings.position === 'append'}
                  onChange={() => saveWritebackSetting({ position: 'append' })}
                  className="accent-[#111214]"
                />
                追加在原文下方
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  checked={settings.position === 'prepend'}
                  onChange={() => saveWritebackSetting({ position: 'prepend' })}
                  className="accent-[#111214]"
                />
                置于原文上方
              </label>
            </div>

            <div className="flex items-center justify-between p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
              <span className="text-[#5E626B]">携带轻量 CyclingHub 署名与引流入口</span>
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
                className="accent-[#111214]"
              />
            </div>

            <div>
              <label className="block text-[#8C9099] mb-1">模拟你在 Strava 手写的原骑行日记</label>
              <textarea
                rows={2}
                value={sampleUserNote}
                onChange={(e) => setSampleUserNote(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                value={selectedActivityId}
                onChange={(e) => setSelectedActivityId(e.target.value)}
                className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214]"
              >
                {appState.activities.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.date} · {a.name.slice(0, 24)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={previewBusy}
                onClick={runPreview}
                className="px-3.5 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white font-medium shrink-0"
              >
                {previewBusy ? '生成中…' : '刷新预览'}
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 flex flex-col">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="text-[#8C9099]">Strava 简介实时预览（原手写日记完整保留）</span>
              {previewHash && <span className="num-tabular text-[11px] text-[#5E626B]">v.{previewHash.slice(0, 8)}</span>}
            </div>
            <pre className="flex-1 p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] whitespace-pre-wrap leading-relaxed font-sans">
              {previewText ||
                (appState.activities.length === 0
                  ? '连接 Intervals.icu / Strava 或上传至少 1 场 .FIT 骑行后，即可在此实时预览所选模板效果。'
                  : '点击「刷新预览」查看效果…')}
            </pre>
          </div>
        </div>
      </section>

      {/* .FIT Upload Strip */}
      <section className="bg-white border border-dashed border-[#C7C5BD] rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-bold text-[#111214]">上传原始 .FIT 骑行记录（Garmin 国行 / 迈金 / iGPSPORT / 高驰）</h3>
          <p className="text-xs text-[#5E626B] mt-1">
            服务端实时解析 1Hz 功率、心率、海拔流 → 连续窗 CP 与室外做功块 → 作为非 Strava 合规数据直接计入全国对比基准。
          </p>
        </div>
        <label className="px-4 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium cursor-pointer shrink-0 text-center">
          {uploadingFit ? '正在解析功率流…' : '选择 .FIT 文件上传'}
          <input
            type="file"
            accept=".fit,.FIT"
            className="hidden"
            disabled={uploadingFit}
            onChange={(e) => handleFitUpload(e.target.files?.[0])}
          />
        </label>
      </section>

      {/* Account Email & Password Binding */}
      <section className="bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-3">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-sm font-bold text-[#111214]">登录邮箱与密码设置</h3>
            <p className="text-xs text-[#5E626B] mt-0.5">
              当前账号：{appState.user?.emailMasked || appState.user?.accountMasked || '已登录'}
              {appState.user?.hasPassword ? ' · 已设置邮箱密码登录' : ' · 补充密码后可同时使用邮箱 + 密码登录'}
            </p>
          </div>
        </div>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!bindEmailInput.trim() && !bindPasswordInput.trim()) return;
            setSavingAccount(true);
            setStatusMsg(null);
            try {
              await apiClient.setEmailPassword({
                email: bindEmailInput.trim() || undefined,
                password: bindPasswordInput || undefined,
              });
              setBindEmailInput('');
              setBindPasswordInput('');
              onStateRefresh();
              setStatusMsg({ type: 'ok', text: '登录邮箱 / 密码已更新，后续可直接用邮箱 + 密码或骑行平台一键登录。' });
            } catch (err: any) {
              setStatusMsg({ type: 'err', text: err.message });
            } finally {
              setSavingAccount(false);
            }
          }}
          className="flex flex-col sm:flex-row gap-2 text-xs"
        >
          <input
            type="email"
            value={bindEmailInput}
            onChange={(e) => setBindEmailInput(e.target.value)}
            placeholder={appState.user?.emailMasked ? `更换邮箱（当前 ${appState.user.emailMasked}）` : '绑定邮箱地址'}
            className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          />
          <input
            type="password"
            minLength={6}
            value={bindPasswordInput}
            onChange={(e) => setBindPasswordInput(e.target.value)}
            placeholder={appState.user?.hasPassword ? '设置新密码（选填，≥6位）' : '设置登录密码（≥6位）'}
            className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          />
          <button
            type="submit"
            disabled={savingAccount || (!bindEmailInput.trim() && bindPasswordInput.length < 6)}
            className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white font-medium shrink-0 disabled:opacity-45"
          >
            {savingAccount ? '保存中…' : '保存账号设置'}
          </button>
        </form>
      </section>

      {/* Platform Matrix */}
      <section className="space-y-3">
        <h3 className="text-base font-bold text-[#111214] tracking-tight">全生态平台连接矩阵</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {PLATFORM_MATRIX.map((p) => (
            <div key={p.name} className="p-5 rounded-2xl bg-white border border-[#E5E4DF] space-y-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <h4 className="font-bold text-[#111214]">{p.name}</h4>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] shrink-0 font-medium ${
                    p.accent
                      ? 'bg-[#D94E1F]/10 text-[#D94E1F]'
                      : 'bg-[#F6F6F3] text-[#5E626B] border border-[#E5E4DF]'
                  }`}
                >
                  {p.badge}
                </span>
              </div>
              <p className="text-[#5E626B] leading-relaxed">
                <strong className="text-[#111214]">Phase 1：</strong>
                {p.phase1}
              </p>
              <p className="text-[#8C9099] leading-relaxed">
                <strong className="text-[#5E626B]">Phase 2：</strong>
                {p.phase2}
              </p>
              <p className="pt-2 border-t border-[#F1F0EB] text-[11px] text-[#5E626B]">{p.guide}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
