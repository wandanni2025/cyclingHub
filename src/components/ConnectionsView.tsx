import { useEffect, useRef, useState } from 'react';
import { apiClient, type ClientAppState } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type { StravaWritebackSettings } from '../types';
import { EcosystemPlatformsGrid } from './EcosystemPlatformsGrid';
import { ConnectWithStravaButton, PoweredByStravaBadge } from './StravaBrand';
import { StravaStubNoticeCard, StravaStubPartialNoticeBar, shouldShowPartialStravaStubNotice } from './StravaStubNoticeCard';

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
  onOpenPro: (trigger?: string) => void;
  onGoLibrary?: () => void;
}

export function ConnectionsView({ appState, localDevAvailable = false, stravaClientId, icuOauth, onStateRefresh, onOpenPro, onGoLibrary }: ConnectionsViewProps) {
  const [settings, setSettings] = useState<StravaWritebackSettings>(appState.stravaWritebackSettings);
  const [sampleUserNote, setSampleUserNote] = useState('今天和车友一起拉了一趟周末长坡，后半程顶住了。');
  const [selectedActivityId, setSelectedActivityId] = useState(appState.activities[0]?.id || '');
  const [previewText, setPreviewText] = useState('');
  const [previewHash, setPreviewHash] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [writingStrava, setWritingStrava] = useState(false);
  const [writebackToast, setWritebackToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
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
  const fitFileInputRef = useRef<HTMLInputElement>(null);

  const isPro = appState.profile.membership === 'pro' || appState.profile.membership === 'pro_race';
  const icuConnected = icuOauth.connected || appState.connections.icu.connected;
  const icuSkippedStravaStubs = appState.connections.icu.skippedStravaStubs ?? 0;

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
    if (patch.template !== undefined) {
      analytics.track('strava_writeback_template', { template: patch.template });
    }
    if (patch.enabled !== undefined) {
      analytics.track('strava_writeback_toggle', { field: 'enabled', value: patch.enabled });
    }
    if (patch.position !== undefined) {
      analytics.track('strava_writeback_toggle', { field: 'position', value: patch.position });
    }
    if (patch.includeSignature !== undefined) {
      analytics.track('strava_writeback_toggle', { field: 'includeSignature', value: patch.includeSignature });
    }
    try {
      await apiClient.updateWritebackSettings(patch);
      onStateRefresh();
      if (selectedActivityId && appState.activities.length > 0) {
        await runPreview(selectedActivityId, sampleUserNote);
      }
    } catch (e: any) {
      setWritebackToast({ type: 'err', text: e.message });
    }
  };

  const runPreview = async (actId = selectedActivityId, note = sampleUserNote) => {
    if (!actId || appState.activities.length === 0) {
      setPreviewText('');
      setPreviewHash('');
      return;
    }
    setPreviewBusy(true);
    try {
      const res = await apiClient.previewStravaWriteback(actId, note);
      setPreviewText(res.mergedDescription);
      setPreviewHash(res.payloadHash);
    } catch (e: any) {
      setWritebackToast({ type: 'err', text: e.message });
    } finally {
      setPreviewBusy(false);
    }
  };

  useEffect(() => {
    if (!selectedActivityId) return;
    const timer = setTimeout(() => {
      runPreview(selectedActivityId, sampleUserNote);
    }, 220);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedActivityId, sampleUserNote]);

  const selectedActivity = appState.activities.find((a) => a.id === selectedActivityId) || null;

  const handleWriteToStrava = async () => {
    if (!selectedActivity?.stravaActivityId) return;
    setWritingStrava(true);
    setWritebackToast(null);
    try {
      const res = await apiClient.executeStravaWriteback(selectedActivity.id, undefined, true);
      analytics.track('strava_writeback_execute', {
        activityId: selectedActivity.id,
        template: settings.template,
        changed: Boolean(res.changed),
        ok: true,
      });
      onStateRefresh();
      setWritebackToast({
        type: 'ok',
        text: res.changed
          ? `已成功写入 Strava 活动「${selectedActivity.name}」的简介（原手写日记完整保留）`
          : `该 Strava 活动简介已是当前版本，无需重复写入`,
      });
    } catch (e: any) {
      analytics.track('strava_writeback_execute', {
        activityId: selectedActivity.id,
        template: settings.template,
        ok: false,
      });
      setWritebackToast({ type: 'err', text: e.message });
    } finally {
      setWritingStrava(false);
    }
  };

  const handleStravaConnect = () => {
    const clientId = stravaClientId || (import.meta as any).env?.VITE_STRAVA_CLIENT_ID;
    analytics.trackImmediate('auth_click_strava', { surface: 'connections', configured: Boolean(clientId) });
    if (!clientId) {
      setStatusMsg({
        type: 'err',
        text: '请先在 .env 配置 STRAVA_CLIENT_ID 与服务端 STRAVA_CLIENT_SECRET。',
      });
      return;
    }
    sessionStorage.setItem('chub_oauth_return_to', '/connections');
    localStorage.setItem('chub_oauth_return_to', '/connections');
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
    const startedAt = Date.now();
    analytics.track('fit_upload_start', { sizeBytes: file.size, surface: 'connections' });
    setUploadingFit(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.uploadFitFile(file);
      analytics.track(
        'fit_upload_success',
        {
          workBlocks: res.activity.workBlocks.length,
          hasPower: res.activity.npWatts > 0,
        },
        Date.now() - startedAt
      );
      onStateRefresh();
      setStatusMsg({
        type: 'ok',
        text: `FIT 解析完成：「${res.activity.name}」· NP ${Math.round(res.activity.npWatts)}W · 识别 ${res.activity.workBlocks.length} 个做功块（非 Strava 合规源，已同步更新六边形与全国基准）`,
      });
    } catch (e: any) {
      analytics.track(
        'fit_upload_error',
        { errorCategory: analytics.classifyError(e) },
        Date.now() - startedAt
      );
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setUploadingFit(false);
    }
  };

  const handleConnectIcuKey = async () => {
    if (!icuApiKeyInput.trim()) return;
    analytics.track('auth_click_icu_key', { surface: 'connections', action: 'submit' });
    setSyncingIcu(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.connectIcuKey(icuApiKeyInput.trim(), icuAthleteIdInput.trim() || undefined);
      setIcuApiKeyInput('');
      setShowApiKeyBox(false);
      onStateRefresh();
      setStatusMsg({
        type: 'ok',
        text: res.sync?.background
          ? `Intervals.icu 已连接（${res.athleteName} · FTP ${res.ftp}W · 体重 ${res.weightKg}kg），正在后台加速同步近 1 年骑行与 1Hz 功率流…`
          : `Intervals.icu 已连接（${res.athleteName} · FTP ${res.ftp}W · 体重 ${res.weightKg}kg），已同步 ${res.sync.fetched} 场近 1 年骑行（解析 ${res.sync.streamFetched} 场峰值 1Hz 功率流）`,
      });
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setSyncingIcu(false);
    }
  };

  const handleSyncIcu = async () => {
    const startedAt = Date.now();
    analytics.track('sync_trigger', { provider: 'icu', surface: 'connections' });
    setSyncingIcu(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.syncIcuActivities(365);
      analytics.track(
        'sync_complete',
        {
          provider: 'icu',
          surface: 'connections',
          fetched: res.sync.fetched,
          streamFetched: res.sync.streamFetched,
          skippedStravaStubs: res.sync.skippedStravaStubs ?? 0,
          totalReal: res.sync.totalReal,
          ok: true,
        },
        Date.now() - startedAt
      );
      onStateRefresh();
      setStatusMsg({
        type: 'ok',
        text: `Intervals.icu 同步完成：拉取 ${res.sync.fetched} 场近 1 年骑行（新增解析 ${res.sync.streamFetched} 场峰值 1Hz 功率流，当前共 ${res.sync.totalReal} 场真实记录）`,
      });
    } catch (e: any) {
      analytics.track('sync_complete', { provider: 'icu', surface: 'connections', ok: false }, Date.now() - startedAt);
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setSyncingIcu(false);
    }
  };

  const handleSyncStrava = async () => {
    const startedAt = Date.now();
    analytics.track('sync_trigger', { provider: 'strava', surface: 'connections' });
    setSyncingStrava(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.syncStravaActivities(365);
      analytics.track(
        'sync_complete',
        {
          provider: 'strava',
          surface: 'connections',
          fetched: res.sync.fetched,
          streamFetched: res.sync.streamFetched,
          totalReal: res.sync.totalReal,
          ok: true,
        },
        Date.now() - startedAt
      );
      onStateRefresh();
      setStatusMsg({
        type: 'ok',
        text: `Strava 同步完成：拉取 ${res.sync.fetched} 场近 1 年骑行（新增解析 ${res.sync.streamFetched} 场峰值 1Hz 功率流，当前共 ${res.sync.totalReal} 场真实记录）`,
      });
    } catch (e: any) {
      analytics.track('sync_complete', { provider: 'strava', surface: 'connections', ok: false }, Date.now() - startedAt);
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

  return (
    <div className="space-y-6">
      {localDevAvailable && (appState.isDemoData || !appState.connections.icu.connected || !appState.connections.strava.connected) && (
        <section className="bg-white border border-[#D94E1F]/35 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#111214]">检测到本机已配置的 Intervals.icu / Strava 凭据</h2>
            <p className="text-xs text-[#5E626B] mt-0.5">
              可一键在服务端安全读取并拉取你最近 1 年真实骑行活动与多维度峰值 1Hz 功率流（凭据绝不暴露到浏览器）。
            </p>
          </div>
          <button
            type="button"
            disabled={syncingLocal}
            onClick={handleLocalDevSync}
            className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium shrink-0 disabled:opacity-50"
          >
            {syncingLocal ? '正在同步近 1 年真实数据…' : '一键同步近 1 年真实数据'}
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
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-[#111214] tracking-tight">Intervals.icu</h2>
              <span className="px-2 py-0.5 text-[10px] rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[#5E626B]">
                双向核心枢纽 · 免费
              </span>
            </div>
            {icuOauth.connected || appState.connections.icu.connected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={syncingIcu}
                  onClick={handleSyncIcu}
                  className="px-3 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium disabled:opacity-50"
                >
                  {syncingIcu ? '同步中…' : '同步近 1 年骑行'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    analytics.track('provider_disconnect', { provider: 'icu' });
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
                  onClick={() => {
                    if (!showApiKeyBox) analytics.track('auth_click_icu_key', { surface: 'connections', action: 'toggle' });
                    setShowApiKeyBox((v) => !v);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#111214] font-medium"
                >
                  API Key 连接
                </button>
                <button
                  type="button"
                  onClick={() => {
                    analytics.trackImmediate('auth_click_icu', { surface: 'connections' });
                    icuOauth.connect();
                  }}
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
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-[#111214] tracking-tight">Strava</h2>
              <span className="px-2 py-0.5 text-[10px] rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[#5E626B]">
                骑行数据源 · 免费
              </span>
            </div>
            {appState.connections.strava.connected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={syncingStrava}
                  onClick={handleSyncStrava}
                  className="px-3 py-1.5 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium disabled:opacity-50"
                >
                  {syncingStrava ? '同步中…' : '同步近 1 年骑行'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    analytics.track('provider_disconnect', { provider: 'strava' });
                    await apiClient.disconnectStrava();
                    onStateRefresh();
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#5E626B]"
                >
                  断开
                </button>
              </div>
            ) : (
              <ConnectWithStravaButton onClick={handleStravaConnect} />
            )}
          </div>
          {!appState.connections.strava.connected && (
            <p className="text-[11px] text-[#8C9099] leading-relaxed">
              Strava 官方扩容审核排队中，如遇授权人数上限，建议优先使用左侧{' '}
              <span className="text-[#5E626B] font-medium">Intervals.icu</span> 连接（无人数上限），或直接上传原始 .fit 文件。
            </p>
          )}
          <div className="text-xs text-[#8C9099] pt-2 border-t border-[#F1F0EB] flex items-center justify-between gap-2 flex-wrap">
            <div>
              状态：
              {appState.connections.strava.connected ? (
                <span className="text-[#111214] font-medium">
                  已连接 {appState.connections.strava.athleteName || 'Strava 骑友'}
                </span>
              ) : (
                <span>未连接</span>
              )}
            </div>
            <PoweredByStravaBadge compact />
          </div>
        </div>
      </section>

      {icuConnected && appState.activities.length === 0 && icuSkippedStravaStubs > 0 ? (
        <StravaStubNoticeCard
          skippedStravaStubs={icuSkippedStravaStubs}
          surface="connections"
          onTriggerUpload={() => fitFileInputRef.current?.click()}
          onConnectStrava={!appState.connections.strava.connected ? handleStravaConnect : undefined}
        />
      ) : (
        shouldShowPartialStravaStubNotice({
          icuConnected,
          stravaConnected: appState.connections.strava.connected,
          validRides: appState.activities.length,
          skippedStravaStubs: icuSkippedStravaStubs,
        }) && (
          <StravaStubPartialNoticeBar
            userId={appState.profile.id}
            validRides={appState.activities.length}
            skippedStravaStubs={icuSkippedStravaStubs}
            surface="connections"
            onUploadFit={() => fitFileInputRef.current?.click()}
          />
        )
      )}

      {/* Ecosystem Icon Grid (Strictly Independent Status) */}
      <EcosystemPlatformsGrid
        uploadingFit={uploadingFit}
        onUploadFit={handleFitUpload}
        onGoLibrary={onGoLibrary}
      />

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
                    onOpenPro('connections_signature_lock');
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

            <div>
              <label className="block text-[#8C9099] mb-1">选择一条骑行预览或手动立即写入 Strava</label>
              <div className="flex items-center gap-2">
                <select
                  value={selectedActivityId}
                  onChange={(e) => {
                    setSelectedActivityId(e.target.value);
                    setWritebackToast(null);
                  }}
                  className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214]"
                >
                  {appState.activities.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.date} · {a.name.slice(0, 24)}
                    </option>
                  ))}
                </select>
                {appState.connections.strava.connected && selectedActivity?.stravaActivityId && (
                  <button
                    type="button"
                    disabled={writingStrava}
                    onClick={handleWriteToStrava}
                    className="px-3.5 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white font-medium shrink-0 disabled:opacity-50"
                  >
                    {writingStrava ? '写入中…' : '立即写入 Strava'}
                  </button>
                )}
              </div>
              {writebackToast && (
                <div
                  className={`mt-2 p-2.5 rounded-xl text-[11px] border ${
                    writebackToast.type === 'ok'
                      ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                      : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
                  }`}
                >
                  {writebackToast.text}
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-7 flex flex-col">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="text-[#8C9099]">
                Strava 简介实时预览（原手写日记完整保留）{previewBusy ? ' · 更新中…' : ''}
              </span>
              {previewHash && <span className="num-tabular text-[11px] text-[#5E626B]">v.{previewHash.slice(0, 8)}</span>}
            </div>
            <pre className="flex-1 p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] whitespace-pre-wrap leading-relaxed font-sans">
              {previewText ||
                (appState.activities.length === 0
                  ? '连接 Intervals.icu / Strava 或上传至少 1 场 .FIT 骑行后，即可在此实时预览所选模板效果。'
                  : '正在生成预览…')}
            </pre>
          </div>
        </div>

        {appState.writebackLogs.length > 0 && (
          <div className="pt-3 border-t border-[#F1F0EB] space-y-2">
            <div className="text-[11px] font-medium text-[#8C9099]">最近简介回写记录</div>
            <div className="divide-y divide-[#F1F0EB] rounded-xl border border-[#E5E4DF] overflow-hidden text-xs">
              {appState.writebackLogs.slice(0, 5).map((log) => (
                <div key={log.id} className="px-3.5 py-2 bg-[#FAF9F6]/60 flex items-center justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-[#111214]">{log.activityName}</span>
                    <span className="text-[11px] text-[#5E626B] ml-2">{log.detail}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-medium ${
                        log.status === 'written'
                          ? 'bg-[#ECFDF3] text-[#067647]'
                          : log.status === 'failed'
                          ? 'bg-[#FEF2F0] text-[#B42318]'
                          : 'bg-[#F6F6F3] text-[#5E626B]'
                      }`}
                    >
                      {log.status === 'written'
                        ? '已写入'
                        : log.status === 'skipped'
                        ? '已跳过'
                        : log.status === 'failed'
                        ? '失败'
                        : '预览'}
                    </span>
                    <span className="text-[10px] text-[#8C9099] num-tabular">
                      {log.timestamp.slice(5, 16).replace('T', ' ')}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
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
            ref={fitFileInputRef}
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
    </div>
  );
}
