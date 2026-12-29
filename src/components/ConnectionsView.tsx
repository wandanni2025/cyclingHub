import { useEffect, useRef, useState } from 'react';
import { apiClient, type ClientAppState } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type { StravaWritebackSettings } from '../types';
import { EcosystemPlatformsGrid, type BatchFitProgress } from './EcosystemPlatformsGrid';
import { extractFitFilesFromZip } from '../utils/zipExtract';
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

const DEFAULT_CUSTOM_TEMPLATE = [
  '🚴 {distance} · {duration} · 爬升 {elevation}',
  '⚡ NP {np}（均功 {avg_watts}）· IF {if} · TSS {tss}',
  '🔥 连续峰值: {peaks}',
  '⛰ 核心分段: {blocks}',
  '🍚 消耗 {kj}（约 {rice}）· 心率 {avg_hr}',
].join('\n');

const CUSTOM_TEMPLATE_STARTERS: Array<{ id: string; label: string; content: string }> = [
  { id: 'default', label: '全能', content: DEFAULT_CUSTOM_TEMPLATE },
  {
    id: 'compact',
    label: '极简',
    content: [
      '⚡ NP {np} · IF {if} · TSS {tss} · 做功 {kj}',
      '🔥 连续峰值: {peaks}',
      '⛰ 真实做功块: {blocks}',
      '🧭 {stimulus}',
    ].join('\n'),
  },
  {
    id: 'detailed',
    label: 'AI点评',
    content: [
      '⚡ NP {np} · IF {if} · TSS {tss} · 做功 {kj}',
      '🔥 连续峰值: {peaks}',
      '⛰ 真实做功块: {blocks}',
      '🧭 {stimulus} · 解耦 {decoupling}',
      '🤖 AI 点评: {ai_comment}',
    ].join('\n'),
  },
  {
    id: 'climb',
    label: '爬坡',
    content: [
      '⛰ {distance} · 爬升 {elevation} · {duration} · NP {np}',
      '🔥 持续峰值: 5m {cp5m} · 20m {cp20m} · 做功 {kj}',
      '📍 核心分段:',
      '{blocks_list}',
    ].join('\n'),
  },
  {
    id: 'social',
    label: '轻社交',
    content: [
      '🚴 {distance} · {duration} · 爬升 {elevation}',
      '⚡ 均功 {avg_watts} · NP {np} · TSS {tss}',
      '🍚 消耗 {kj}（约 {rice}，记得补碳）',
      '🏷 {stimulus}',
    ].join('\n'),
  },
];

const CUSTOM_TEMPLATE_TOKENS: Array<{ label: string; token: string }> = [
  { label: '距离', token: '{distance}' },
  { label: '时长', token: '{duration}' },
  { label: '爬升', token: '{elevation}' },
  { label: 'NP', token: '{np}' },
  { label: '均功', token: '{avg_watts}' },
  { label: 'IF', token: '{if}' },
  { label: 'TSS', token: '{tss}' },
  { label: '做功kJ', token: '{kj}' },
  { label: '米饭碗数', token: '{rice}' },
  { label: '心率', token: '{avg_hr}' },
  { label: '解耦%', token: '{decoupling}' },
  { label: '连续峰值', token: '{peaks}' },
  { label: '5m峰值', token: '{cp5m}' },
  { label: '20m峰值', token: '{cp20m}' },
  { label: '单行分段', token: '{blocks}' },
  { label: '多行分段', token: '{blocks_list}' },
  { label: '训练刺激', token: '{stimulus}' },
  { label: 'AI短评', token: '{ai_comment}' },
];

export function ConnectionsView({ appState, localDevAvailable = false, stravaClientId, icuOauth, onStateRefresh, onOpenPro, onGoLibrary }: ConnectionsViewProps) {
  const [settings, setSettings] = useState<StravaWritebackSettings>(appState.stravaWritebackSettings);
  const [customTemplateDraft, setCustomTemplateDraft] = useState<string>(
    appState.stravaWritebackSettings.customTemplate || DEFAULT_CUSTOM_TEMPLATE
  );
  const [customSaveStatus, setCustomSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [selectedActivityId, setSelectedActivityId] = useState(
    () =>
      appState.activities.find((a) => a?.stravaActivityId)?.id ||
      appState.activities[0]?.id ||
      ''
  );
  const [userNoteInput, setUserNoteInput] = useState('');
  const [originalStravaNote, setOriginalStravaNote] = useState('');
  const [noteEditedByUser, setNoteEditedByUser] = useState(false);
  const [loadingActivityNote, setLoadingActivityNote] = useState(false);
  const [noteMeta, setNoteMeta] = useState<{
    loadedActivityId: string;
    fetchedFromStrava: boolean;
    hasExistingReportOnStrava: boolean;
  }>({
    loadedActivityId: '',
    fetchedFromStrava: false,
    hasExistingReportOnStrava: false,
  });
  const [previewText, setPreviewText] = useState('');
  const [previewHash, setPreviewHash] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [writingStrava, setWritingStrava] = useState(false);
  const [writebackToast, setWritebackToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [uploadingFit, setUploadingFit] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchFitProgress | null>(null);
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
  const customTplTextareaRef = useRef<HTMLTextAreaElement>(null);
  const customDirtyRef = useRef(false);
  const customSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewSeqRef = useRef(0);

  const isPro = appState.profile.membership === 'pro' || appState.profile.membership === 'pro_race';
  const icuConnected = icuOauth.connected || appState.connections.icu.connected;
  const icuSkippedStravaStubs = appState.connections.icu.skippedStravaStubs ?? 0;

  useEffect(() => {
    setSettings((prev) => ({
      ...appState.stravaWritebackSettings,
      customTemplate: customDirtyRef.current
        ? prev.customTemplate
        : appState.stravaWritebackSettings.customTemplate,
    }));
    if (!customDirtyRef.current && appState.stravaWritebackSettings.customTemplate) {
      setCustomTemplateDraft(appState.stravaWritebackSettings.customTemplate);
    }
  }, [appState.stravaWritebackSettings]);

  useEffect(() => {
    if (appState.activities.length > 0 && !appState.activities.some((a) => a.id === selectedActivityId)) {
      const nextId =
        appState.activities.find((a) => a?.stravaActivityId)?.id ||
        appState.activities[0].id;
      setSelectedActivityId(nextId);
    }
  }, [appState.activities, selectedActivityId]);

  useEffect(() => {
    return () => {
      if (customSaveTimerRef.current) clearTimeout(customSaveTimerRef.current);
    };
  }, []);

  const buildEffectiveSettings = (
    base: StravaWritebackSettings = settings,
    draft: string = customTemplateDraft
  ): StravaWritebackSettings => ({
    ...base,
    customTemplate: draft,
  });

  const runPreview = async (opts: {
    actId?: string;
    existingNote?: string;
    fetchLiveStravaNote?: boolean;
    overrideSettings?: StravaWritebackSettings;
  }) => {
    const actId = opts.actId ?? selectedActivityId;
    if (!actId || appState.activities.length === 0) {
      setPreviewText('');
      setPreviewHash('');
      return;
    }
    const seq = ++previewSeqRef.current;
    setPreviewBusy(true);
    if (opts.fetchLiveStravaNote) {
      setLoadingActivityNote(true);
    }
    try {
      const effective = opts.overrideSettings ?? buildEffectiveSettings();
      const res = await apiClient.previewStravaWriteback(
        actId,
        opts.fetchLiveStravaNote ? undefined : opts.existingNote ?? userNoteInput,
        effective
      );
      if (seq !== previewSeqRef.current) return;
      if (opts.fetchLiveStravaNote) {
        const pulledNote = res.sourceUserNote ?? '';
        setOriginalStravaNote(pulledNote);
        setUserNoteInput(pulledNote);
        setNoteEditedByUser(false);
        setNoteMeta({
          loadedActivityId: actId,
          fetchedFromStrava: Boolean(res.fetchedFromStrava),
          hasExistingReportOnStrava: Boolean(res.hasExistingReportOnStrava),
        });
      }
      setPreviewText(res.mergedDescription);
      setPreviewHash(res.payloadHash);
    } catch (e: any) {
      if (seq === previewSeqRef.current) {
        setWritebackToast({ type: 'err', text: e.message });
      }
    } finally {
      if (seq === previewSeqRef.current) {
        setPreviewBusy(false);
        setLoadingActivityNote(false);
      }
    }
  };

  // Whenever selectedActivityId changes, pull that day's real Strava description (stripped of old report block)
  // and render an accurate live preview immediately.
  useEffect(() => {
    if (!selectedActivityId || appState.activities.length === 0) return;
    runPreview({
      actId: selectedActivityId,
      fetchLiveStravaNote: true,
      overrideSettings: buildEffectiveSettings(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedActivityId]);

  // Debounced live preview when user manually edits the note input or custom template draft
  useEffect(() => {
    if (!selectedActivityId || noteMeta.loadedActivityId !== selectedActivityId) return;
    const timer = setTimeout(() => {
      runPreview({
        actId: selectedActivityId,
        existingNote: userNoteInput,
        fetchLiveStravaNote: false,
        overrideSettings: buildEffectiveSettings(),
      });
    }, 200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userNoteInput, customTemplateDraft]);

  const saveWritebackSetting = async (patch: Partial<StravaWritebackSettings>) => {
    const nextPatch: Partial<StravaWritebackSettings> =
      patch.template === 'custom' && patch.customTemplate === undefined
        ? { ...patch, customTemplate: customTemplateDraft }
        : patch;
    const next = buildEffectiveSettings({ ...settings, ...nextPatch }, nextPatch.customTemplate ?? customTemplateDraft);
    setSettings(next);
    if (nextPatch.template !== undefined) {
      analytics.track('strava_writeback_template', { template: nextPatch.template });
    }
    if (nextPatch.enabled !== undefined) {
      analytics.track('strava_writeback_toggle', { field: 'enabled', value: nextPatch.enabled });
    }
    if (nextPatch.position !== undefined) {
      analytics.track('strava_writeback_toggle', { field: 'position', value: nextPatch.position });
    }
    if (nextPatch.includeSignature !== undefined) {
      analytics.track('strava_writeback_toggle', { field: 'includeSignature', value: nextPatch.includeSignature });
    }
    if (selectedActivityId && appState.activities.length > 0) {
      runPreview({
        actId: selectedActivityId,
        existingNote: userNoteInput,
        fetchLiveStravaNote: noteMeta.loadedActivityId !== selectedActivityId,
        overrideSettings: next,
      });
    }
    try {
      await apiClient.updateWritebackSettings(nextPatch);
      onStateRefresh();
    } catch (e: any) {
      setWritebackToast({ type: 'err', text: e.message });
    }
  };

  const handleCustomTemplateChange = (nextDraft: string) => {
    const bounded = nextDraft.slice(0, 800);
    customDirtyRef.current = true;
    setCustomTemplateDraft(bounded);
    setSettings((prev) => ({ ...prev, template: 'custom', customTemplate: bounded }));
    setCustomSaveStatus('saving');
    if (customSaveTimerRef.current) clearTimeout(customSaveTimerRef.current);
    customSaveTimerRef.current = setTimeout(async () => {
      try {
        await apiClient.updateWritebackSettings({ template: 'custom', customTemplate: bounded });
        customDirtyRef.current = false;
        setCustomSaveStatus('saved');
        onStateRefresh();
      } catch (e: any) {
        customDirtyRef.current = false;
        setCustomSaveStatus('idle');
        setWritebackToast({ type: 'err', text: e.message });
      }
    }, 600);
  };

  const insertCustomToken = (token: string) => {
    const el = customTplTextareaRef.current;
    const start = el ? el.selectionStart ?? customTemplateDraft.length : customTemplateDraft.length;
    const end = el ? el.selectionEnd ?? start : start;
    const nextVal = `${customTemplateDraft.slice(0, start)}${token}${customTemplateDraft.slice(end)}`.slice(0, 800);
    handleCustomTemplateChange(nextVal);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = Math.min(start + token.length, nextVal.length);
      el.setSelectionRange(pos, pos);
    });
  };

  const selectedActivity = appState.activities.find((a) => a.id === selectedActivityId) || null;

  const handleWriteToStrava = async () => {
    if (!selectedActivity?.stravaActivityId) return;
    setWritingStrava(true);
    setWritebackToast(null);
    try {
      // Flush any unsaved custom template draft before executing live Strava writeback
      if (settings.template === 'custom' && customDirtyRef.current) {
        if (customSaveTimerRef.current) clearTimeout(customSaveTimerRef.current);
        await apiClient.updateWritebackSettings({
          template: 'custom',
          customTemplate: customTemplateDraft,
        });
        customDirtyRef.current = false;
        setCustomSaveStatus('saved');
      }
      const res = await apiClient.executeStravaWriteback(selectedActivity.id, undefined, true);
      analytics.track('strava_writeback_execute', {
        activityId: selectedActivity.id,
        template: settings.template,
        changed: Boolean(res.changed),
        ok: true,
      });
      onStateRefresh();
      await runPreview({
        actId: selectedActivity.id,
        fetchLiveStravaNote: true,
        overrideSettings: buildEffectiveSettings(),
      });
      setWritebackToast({
        type: 'ok',
        text: res.changed
          ? `已成功写入 Strava 活动「${selectedActivity.name}」的简介（原手写文案完整保留）`
          : `该 Strava 活动简介已是当前模板最新版本，无需重复写入`,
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

  const handleBatchFitUpload = async (inputFiles: FileList | File[]) => {
    const rawFiles = Array.from(inputFiles || []);
    if (rawFiles.length === 0) return;

    const startedAt = Date.now();
    setUploadingFit(true);
    setStatusMsg(null);

    try {
      const queue: Array<File | { name: string; bytes: Uint8Array }> = [];
      const preErrors: Array<{ name: string; detail: string }> = [];
      let zipCount = 0;
      let zipFitCount = 0;

      for (const f of rawFiles) {
        if (/\.zip$/i.test(f.name)) {
          zipCount++;
          try {
            const ab = await f.arrayBuffer();
            const extracted = await extractFitFilesFromZip(ab);
            zipFitCount += extracted.files.length;
            for (const entry of extracted.files) {
              queue.push(entry);
            }
            for (const errMsg of extracted.skippedErrors) {
              preErrors.push({ name: f.name, detail: errMsg });
            }
            if (extracted.files.length === 0) {
              preErrors.push({ name: f.name, detail: '压缩包内未找到 .fit 文件' });
            }
          } catch (err: any) {
            preErrors.push({ name: f.name, detail: err?.message || 'ZIP 解压失败' });
          }
        } else if (/\.fit$/i.test(f.name)) {
          queue.push(f);
        } else {
          preErrors.push({ name: f.name, detail: '仅支持 .fit 或 .zip 格式' });
        }
      }

      if (queue.length === 0) {
        setStatusMsg({
          type: 'err',
          text: preErrors[0]?.detail || '未检测到可解析的 .fit 文件，请重新选择 .fit 或包含 .fit 的 .zip 压缩包',
        });
        return;
      }

      analytics.track('fit_upload_start', {
        fileCount: queue.length,
        zipCount,
        surface: 'connections',
      });

      const progress: BatchFitProgress = {
        running: true,
        total: queue.length,
        done: 0,
        added: 0,
        updated: 0,
        duplicates: 0,
        errors: preErrors.length,
        zipExtractedInfo:
          zipCount > 0 ? `已从 ${zipCount} 个 .zip 压缩包提取 ${zipFitCount} 个 .fit 历史记录（本地解压，并发解析）` : undefined,
        items: preErrors.map((e) => ({ name: e.name, status: 'error' as const, detail: e.detail })),
      };
      setBatchProgress({ ...progress, items: [...progress.items] });

      const isBatch = queue.length > 1;
      const concurrency = isBatch ? 3 : 1;
      let nextIdx = 0;

      await Promise.all(
        Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
          while (nextIdx < queue.length) {
            const cur = queue[nextIdx++];
            try {
              const res = await apiClient.uploadFitFile(cur, { skipBenchmark: isBatch });
              if (res.duplicate) {
                progress.duplicates++;
                progress.items.push({ name: cur.name, status: 'duplicate', detail: '已存在 · SHA 去重' });
              } else if ((res.added || 0) > 0) {
                progress.added++;
                progress.items.push({
                  name: cur.name,
                  status: 'added',
                  detail: `新增 · ${Math.round(res.activity.npWatts)}W NP`,
                });
              } else {
                progress.updated++;
                progress.items.push({
                  name: cur.name,
                  status: 'updated',
                  detail: `更新 · ${Math.round(res.activity.npWatts)}W NP`,
                });
              }
            } catch (err: any) {
              progress.errors++;
              const shortErr = String(err?.message || '解析失败').replace(/^FIT 解析失败:\s*/, '').slice(0, 26);
              progress.items.push({ name: cur.name, status: 'error', detail: shortErr });
            } finally {
              progress.done++;
              setBatchProgress({ ...progress, items: [...progress.items] });
            }
          }
        })
      );

      if (isBatch && (progress.added > 0 || progress.updated > 0)) {
        await apiClient.refreshEmpiricalBenchmark().catch(() => {});
      }

      progress.running = false;
      setBatchProgress({ ...progress, items: [...progress.items] });
      analytics.track(
        'fit_upload_success',
        {
          total: progress.total,
          added: progress.added,
          updated: progress.updated,
          duplicates: progress.duplicates,
          errors: progress.errors,
        },
        Date.now() - startedAt
      );
      onStateRefresh();

      if (progress.added + progress.updated > 0) {
        setStatusMsg({
          type: 'ok',
          text: `批量解析完成：新增 ${progress.added} 场${progress.updated ? `、更新 ${progress.updated} 场` : ''}${progress.duplicates ? `、去重跳过 ${progress.duplicates} 场` : ''}${progress.errors ? `、跳过异常 ${progress.errors} 场` : ''}（已校准 UTC+8 日期并同步更新能力雷达）`,
        });
      } else if (progress.duplicates > 0) {
        setStatusMsg({
          type: 'ok',
          text: `全部 ${progress.duplicates} 个 .FIT 文件已在你的历史记录中（已自动按文件指纹去重，无需重复导入）。`,
        });
      } else {
        setStatusMsg({
          type: 'err',
          text: progress.items.find((x) => x.status === 'error')?.detail || '所有文件均未包含有效功率数据或解析失败。',
        });
      }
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
    <div className="space-y-4 sm:space-y-5">
      {localDevAvailable && (appState.isDemoData || !appState.connections.icu.connected || !appState.connections.strava.connected) && (
        <section className="bg-white border border-[#D94E1F]/35 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#111214]">本机已配置 Intervals.icu / Strava 凭据</h2>
            <p className="text-xs text-[#5E626B] mt-0.5">一键拉取近 1 年真实骑行与 1Hz 功率流</p>
          </div>
          <button
            type="button"
            disabled={syncingLocal}
            onClick={handleLocalDevSync}
            className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium shrink-0 disabled:opacity-50"
          >
            {syncingLocal ? '同步中…' : '同步近 1 年数据'}
          </button>
        </section>
      )}

      {statusMsg && (
        <div
          className={`p-3 rounded-xl text-xs border ${
            statusMsg.type === 'ok'
              ? 'bg-white border-[#D0CEC7] text-[#111214]'
              : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Primary Hubs: ICU + Strava */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 sm:gap-4">
        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <img
                src="/brand/devices/intervals.png"
                alt="Intervals.icu"
                className="w-6 h-6 rounded-[6px] object-cover ring-1 ring-black/10 shadow-[0_1px_2px_rgba(17,18,20,0.08)] shrink-0"
              />
              <h2 className="text-base font-bold text-[#111214] tracking-tight">Intervals.icu</h2>
              <span className="px-2 py-0.5 text-[10px] rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[#5E626B]">
                双向同步 · 推荐
              </span>
            </div>
            {icuConnected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={syncingIcu}
                  onClick={handleSyncIcu}
                  className="btn-surface inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50"
                >
                  <svg viewBox="0 0 16 16" className={`w-3.5 h-3.5 text-[#D94E1F] ${syncingIcu ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <path d="M13.2 8a5.2 5.2 0 0 1-9.1 3.4M2.8 8a5.2 5.2 0 0 1 9.1-3.4M12 2.5v2.2H9.8M4 13.5v-2.2h2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {syncingIcu ? '同步中…' : '同步骑行'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    analytics.track('provider_disconnect', { provider: 'icu' });
                    await icuOauth.disconnect();
                    onStateRefresh();
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#5E626B] transition-colors"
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
                  className="btn-surface px-2.5 py-1.5 rounded-lg text-xs font-medium"
                >
                  API Key
                </button>
                <button
                  type="button"
                  onClick={() => {
                    analytics.trackImmediate('auth_click_icu', { surface: 'connections' });
                    icuOauth.connect();
                  }}
                  className="btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold"
                >
                  OAuth 连接
                </button>
              </div>
            )}
          </div>

          {showApiKeyBox && !icuConnected && (
            <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2 text-xs">
              <div className="text-[11px] text-[#5E626B]">Intervals.icu → Settings → Developer Settings → API Key</div>
              <div className="flex gap-2 flex-wrap">
                <input
                  type="password"
                  value={icuApiKeyInput}
                  onChange={(e) => setIcuApiKeyInput(e.target.value)}
                  placeholder="API Key"
                  className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214]"
                />
                <input
                  type="text"
                  value={icuAthleteIdInput}
                  onChange={(e) => setIcuAthleteIdInput(e.target.value)}
                  placeholder="Athlete ID（选填）"
                  className="w-32 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214]"
                />
                <button
                  type="button"
                  disabled={syncingIcu || !icuApiKeyInput.trim()}
                  onClick={handleConnectIcuKey}
                  className="btn-primary px-3.5 py-1.5 rounded-lg font-semibold disabled:opacity-50"
                >
                  {syncingIcu ? '验证中…' : '连接'}
                </button>
              </div>
            </div>
          )}

          <div className="text-xs text-[#8C9099] pt-2 border-t border-[#F1F0EB] flex items-center justify-between gap-2">
            {icuConnected ? (
              <span className="inline-flex items-center gap-1.5 text-[#111214] font-medium">
                <span className="w-2 h-2 rounded-full bg-[#16A34A]" />
                {icuOauth.athlete?.name || appState.connections.icu.athleteName}
                <span className="text-[11px] text-[#8C9099] font-normal">
                  · {appState.connections.icu.authType === 'api_key' ? 'API Key' : 'OAuth'}
                </span>
              </span>
            ) : (
              <span>Garmin / 高驰 / Wahoo / Zwift 用户推荐通过 ICU 自动汇聚</span>
            )}
          </div>
          {icuOauth.error && <div className="text-xs text-[#D94E1F]">{icuOauth.error}</div>}
        </div>

        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-[#111214] tracking-tight">Strava</h2>
              <span className="px-2 py-0.5 text-[10px] rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[#5E626B]">
                骑行与回写
              </span>
            </div>
            {appState.connections.strava.connected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={syncingStrava}
                  onClick={handleSyncStrava}
                  className="btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50"
                >
                  {syncingStrava ? '同步中…' : '同步骑行'}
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
            <p className="text-[11px] text-[#8C9099]">
              官方扩容审核中 · 若遇名额上限请优先用 Intervals.icu 或导入 .FIT
            </p>
          )}

          <div className="text-xs text-[#8C9099] pt-2 border-t border-[#F1F0EB] flex items-center justify-between gap-2 flex-wrap">
            {appState.connections.strava.connected ? (
              <span className="inline-flex items-center gap-1.5 text-[#111214] font-medium">
                <span className="w-2 h-2 rounded-full bg-[#16A34A]" />
                {appState.connections.strava.athleteName || 'Strava 骑友'}
              </span>
            ) : (
              <span>未连接</span>
            )}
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

      {/* Unified Batch .FIT / .ZIP Upload & 9-Brand Device Ecosystem Card */}
      <EcosystemPlatformsGrid
        uploadingFit={uploadingFit}
        batchProgress={batchProgress}
        onUploadFiles={handleBatchFitUpload}
        onGoLibrary={onGoLibrary}
        fileInputRef={fitFileInputRef}
      />

      {/* Riduck-style Auto Description Settings */}
      <section className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2 pb-3 border-b border-[#F1F0EB]">
          <h3 className="text-sm sm:text-base font-bold text-[#111214] tracking-tight">Strava 简介自动战报</h3>
          <label className="inline-flex items-center gap-2 text-xs text-[#111214] font-medium cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => saveWritebackSetting({ enabled: e.target.checked })}
              className="w-3.5 h-3.5 rounded accent-[#D94E1F]"
            />
            <span>骑行后自动写入（保留手写原文）</span>
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5">
          <div className="lg:col-span-5 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'compact', title: '极简指标', desc: 'NP/IF/TSS + 峰值' },
                  { id: 'detailed', title: '详细 + 点评', desc: '做功块 + AI 短评' },
                  { id: 'climb_blocks', title: '爬坡战报', desc: '爬升与分段保持' },
                  { id: 'social_minimal', title: '轻社交打卡', desc: '距离爬升 + 消耗' },
                ] as const
              ).map((tpl) => {
                const active = settings.template === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => saveWritebackSetting({ template: tpl.id })}
                    className={`relative py-2.5 px-3 rounded-xl text-left ${
                      active ? 'card-selected' : 'card-selectable'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className={`font-semibold ${active ? 'text-[#111214]' : 'text-[#2C2F36]'}`}>
                        {tpl.title}
                      </span>
                      {active && (
                        <span className="w-4 h-4 rounded-full bg-[#111214]/8 border border-[#6E727B]/40 text-[#111214] text-[9px] font-bold flex items-center justify-center shrink-0">
                          ✓
                        </span>
                      )}
                    </div>
                    <div className={`text-[10px] mt-0.5 ${active ? 'text-[#5E626B]' : 'text-[#8C9099]'}`}>
                      {tpl.desc}
                    </div>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => saveWritebackSetting({ template: 'custom', customTemplate: customTemplateDraft })}
                className={`col-span-2 py-2.5 px-3 rounded-xl text-left flex items-center justify-between gap-2 ${
                  settings.template === 'custom' ? 'card-selected' : 'card-selectable'
                }`}
              >
                <div>
                  <div className={`font-semibold ${settings.template === 'custom' ? 'text-[#111214]' : 'text-[#2C2F36]'}`}>
                    自定义模板
                  </div>
                  <div className="text-[10px] text-[#8C9099] mt-0.5">自由编排文案、Emoji 与 {'{变量}'} 指标占位符</div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-semibold shrink-0 ${
                    settings.template === 'custom'
                      ? 'bg-[#FFF0EA] border border-[#F1C9B9] text-[#BF3E13]'
                      : 'bg-white border border-[#E5E4DF] text-[#5E626B]'
                  }`}
                >
                  {settings.template === 'custom' ? '编辑中 ✓' : '自定义'}
                </span>
              </button>
            </div>

            {settings.template === 'custom' && (
              <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
                  <span className="font-medium text-[#111214]">
                    自定义战报模板
                    {customSaveStatus === 'saving' && (
                      <span className="text-[#8C9099] font-normal ml-1.5">· 保存中…</span>
                    )}
                    {customSaveStatus === 'saved' && (
                      <span className="text-[#15803D] font-normal ml-1.5">· 已保存</span>
                    )}
                  </span>
                  <div className="flex items-center gap-1 flex-wrap">
                    <span className="text-[10px] text-[#8C9099]">载入起点:</span>
                    {CUSTOM_TEMPLATE_STARTERS.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => handleCustomTemplateChange(st.content)}
                        className="px-1.5 py-0.5 rounded bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[10px] text-[#5E626B] hover:text-[#111214]"
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                <textarea
                  ref={customTplTextareaRef}
                  rows={5}
                  maxLength={800}
                  value={customTemplateDraft}
                  onChange={(e) => handleCustomTemplateChange(e.target.value)}
                  placeholder="输入自定义战报模板，点击下方变量一键插入…"
                  className="w-full px-3 py-2 rounded-xl bg-white border border-[#E5E4DF] text-[11px] font-mono leading-relaxed text-[#111214] focus:outline-none focus:border-[#111214] resize-y"
                />

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-[#8C9099]">
                    <span>点击插入指标变量（该场缺失的 · 子句会自动隐藏）</span>
                    <span className="num-tabular">{customTemplateDraft.length}/800</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {CUSTOM_TEMPLATE_TOKENS.map((item) => (
                      <button
                        key={item.token}
                        type="button"
                        onClick={() => insertCustomToken(item.token)}
                        title={item.token}
                        className="btn-surface px-2 py-0.5 rounded-md text-[10px] hover:border-[#D94E1F] hover:text-[#BF3E13]"
                      >
                        +{item.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="segmented-track inline-flex p-0.5 rounded-lg">
                {(
                  [
                    ['append', '原文下方'],
                    ['prepend', '原文上方'],
                  ] as const
                ).map(([pos, label]) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={() => saveWritebackSetting({ position: pos })}
                    className={`px-2.5 py-1 rounded-md text-[11px] transition-all ${
                      settings.position === pos ? 'segmented-btn-active' : 'text-[#5E626B] hover:text-[#111214]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-1.5 text-[11px] text-[#5E626B] cursor-pointer select-none">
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
                  className="w-3.5 h-3.5 rounded accent-[#D94E1F]"
                />
                <span>附 CyclingHub 署名</span>
              </label>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#8C9099]">
                  {loadingActivityNote
                    ? '正在读取该场 Strava 原有文案…'
                    : noteEditedByUser && userNoteInput !== originalStravaNote
                      ? '预览模拟文案（实际写入时自动保留线上原文）'
                      : noteMeta.fetchedFromStrava
                        ? originalStravaNote
                          ? `已载入该场 Strava 原有文案${noteMeta.hasExistingReportOnStrava ? '（已剥离旧战报）' : ''}`
                          : `该场 Strava 暂无手写文案${noteMeta.hasExistingReportOnStrava ? '（线上已有战报块）' : ''}`
                        : '预览附加文案（可输入文字测试合并排版）'}
                </span>
                {noteEditedByUser && userNoteInput !== originalStravaNote && (
                  <button
                    type="button"
                    onClick={() => {
                      setUserNoteInput(originalStravaNote);
                      setNoteEditedByUser(false);
                    }}
                    className="text-[11px] text-[#D94E1F] hover:underline shrink-0"
                  >
                    恢复该场原文
                  </button>
                )}
              </div>
              <textarea
                rows={2}
                value={userNoteInput}
                onChange={(e) => {
                  setUserNoteInput(e.target.value);
                  setNoteEditedByUser(true);
                }}
                placeholder={
                  loadingActivityNote
                    ? '正在同步该场 Strava 原有简介…'
                    : noteMeta.fetchedFromStrava
                      ? '该场暂无手写简介（可在此输入文字模拟合并预览）…'
                      : '可输入模拟手写日记测试合并排版…'
                }
                className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214] resize-y"
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                value={selectedActivityId}
                onChange={(e) => {
                  setSelectedActivityId(e.target.value);
                  setWritebackToast(null);
                }}
                className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214]"
              >
                {appState.activities
                  .filter((a) => a && typeof a.id === 'string' && typeof a.date === 'string')
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.date} · {(a.name || '骑行记录').slice(0, 22)}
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
                  {writingStrava ? '写入中…' : '写入 Strava'}
                </button>
              )}
            </div>
            {writebackToast && (
              <div
                className={`p-2.5 rounded-xl text-[11px] border ${
                  writebackToast.type === 'ok'
                    ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                    : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
                }`}
              >
                {writebackToast.text}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 flex flex-col">
            <div className="flex items-center justify-between text-[11px] mb-1.5">
              <span className="text-[#8C9099]">实时预览{previewBusy ? ' · 更新中…' : ''}</span>
              {previewHash && <span className="num-tabular text-[#5E626B]">v.{previewHash.slice(0, 8)}</span>}
            </div>
            <pre className="flex-1 p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] whitespace-pre-wrap leading-relaxed font-sans">
              {previewText || (appState.activities.length === 0 ? '同步至少 1 场骑行后可预览战报排版' : '生成预览中…')}
            </pre>
          </div>
        </div>

        {appState.writebackLogs.length > 0 && (
          <div className="pt-3 border-t border-[#F1F0EB] space-y-1.5">
            <div className="text-[11px] font-medium text-[#8C9099]">最近回写</div>
            <div className="divide-y divide-[#F1F0EB] rounded-xl border border-[#E5E4DF] overflow-hidden text-xs">
              {appState.writebackLogs.slice(0, 5).map((log) => (
                <div key={log.id} className="px-3 py-2 bg-[#FAF9F6]/60 flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate">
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
                      {(log.timestamp || '').slice(5, 16).replace('T', ' ')}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Account Email & Password Binding */}
      <section className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-bold text-[#111214]">邮箱与密码登录</h3>
          <span className="text-xs text-[#5E626B] num-tabular">
            {appState.user?.emailMasked || appState.user?.accountMasked || '已登录'}
            {appState.user?.hasPassword ? ' · 已设密码' : ''}
          </span>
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
              setStatusMsg({ type: 'ok', text: '登录邮箱 / 密码已更新。' });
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
            placeholder={appState.user?.emailMasked ? `更换邮箱（${appState.user.emailMasked}）` : '绑定邮箱地址'}
            className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          />
          <input
            type="password"
            minLength={6}
            value={bindPasswordInput}
            onChange={(e) => setBindPasswordInput(e.target.value)}
            placeholder={appState.user?.hasPassword ? '新密码（≥6位）' : '设置密码（≥6位）'}
            className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          />
          <button
            type="submit"
            disabled={savingAccount || (!bindEmailInput.trim() && bindPasswordInput.length < 6)}
            className="btn-surface px-4 py-2 rounded-xl font-semibold shrink-0 disabled:opacity-45"
          >
            {savingAccount ? '保存中…' : '保存'}
          </button>
        </form>
      </section>
    </div>
  );
}
