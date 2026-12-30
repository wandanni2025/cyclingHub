import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { apiClient, type ClientAppState } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type { StravaWritebackSettings } from '../types';
import { EcosystemPlatformsGrid, type BatchFitProgress } from './EcosystemPlatformsGrid';
import { extractFitFilesFromZip } from '../utils/zipExtract';
import { ConnectWithStravaButton, PoweredByStravaBadge } from './StravaBrand';
import {
  IcuZwiftDirectGuideCard,
  StravaStubNoticeCard,
  StravaStubPartialNoticeBar,
  shouldShowIcuZwiftDirectGuide,
  shouldShowPartialStravaStubNotice,
} from './StravaStubNoticeCard';
import { SyncFaqCard } from './SyncFaqCard';

interface ConnectionsViewProps {
  appState: ClientAppState;
  localDevAvailable?: boolean;
  stravaClientId?: string;
  stravaAtCapacity?: boolean;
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

const DEFAULT_CUSTOM_TEMPLATE_EN = [
  '🚴 {distance} · {duration} · {elevation} elev',
  '⚡ NP {np} (Avg {avg_watts}) · IF {if} · TSS {tss}',
  '🔥 Peaks: {peaks}',
  '⛰ Key blocks: {blocks}',
  '🍚 Work {kj} (~{rice}) · Avg HR {avg_hr}',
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

const CUSTOM_TEMPLATE_STARTERS_EN: Array<{ id: string; label: string; content: string }> = [
  { id: 'default', label: 'All-in-One', content: DEFAULT_CUSTOM_TEMPLATE_EN },
  {
    id: 'compact',
    label: 'Compact',
    content: [
      '⚡ NP {np} · IF {if} · TSS {tss} · Work {kj}',
      '🔥 Peaks: {peaks}',
      '⛰ Work blocks: {blocks}',
      '🧭 {stimulus}',
    ].join('\n'),
  },
  {
    id: 'detailed',
    label: 'AI Note',
    content: [
      '⚡ NP {np} · IF {if} · TSS {tss} · Work {kj}',
      '🔥 Peaks: {peaks}',
      '⛰ Work blocks: {blocks}',
      '🧭 {stimulus} · Decoupling {decoupling}',
      '🤖 AI Coach: {ai_comment}',
    ].join('\n'),
  },
  {
    id: 'climb',
    label: 'Climb',
    content: [
      '⛰ {distance} · {elevation} elev · {duration} · NP {np}',
      '🔥 Sustained peaks: 5m {cp5m} · 20m {cp20m} · Work {kj}',
      '📍 Key splits:',
      '{blocks_list}',
    ].join('\n'),
  },
  {
    id: 'social',
    label: 'Social',
    content: [
      '🚴 {distance} · {duration} · {elevation} elev',
      '⚡ Avg {avg_watts} · NP {np} · TSS {tss}',
      '🍚 Burned {kj} (~{rice} — refuel carbs)',
      '🏷 {stimulus}',
    ].join('\n'),
  },
];

const CUSTOM_TEMPLATE_TOKENS: Array<{ label: string; labelEn: string; token: string }> = [
  { label: '距离', labelEn: 'Distance', token: '{distance}' },
  { label: '时长', labelEn: 'Duration', token: '{duration}' },
  { label: '爬升', labelEn: 'Elev Gain', token: '{elevation}' },
  { label: 'NP', labelEn: 'NP', token: '{np}' },
  { label: '均功', labelEn: 'Avg Power', token: '{avg_watts}' },
  { label: 'IF', labelEn: 'IF', token: '{if}' },
  { label: 'TSS', labelEn: 'TSS', token: '{tss}' },
  { label: '做功kJ', labelEn: 'Work kJ', token: '{kj}' },
  { label: '米饭碗数', labelEn: 'Rice Bowls', token: '{rice}' },
  { label: '心率', labelEn: 'Avg HR', token: '{avg_hr}' },
  { label: '解耦%', labelEn: 'Decoupling %', token: '{decoupling}' },
  { label: '连续峰值', labelEn: 'Peak Powers', token: '{peaks}' },
  { label: '5m峰值', labelEn: '5m Peak', token: '{cp5m}' },
  { label: '20m峰值', labelEn: '20m Peak', token: '{cp20m}' },
  { label: '单行分段', labelEn: 'Inline Blocks', token: '{blocks}' },
  { label: '多行分段', labelEn: 'Block List', token: '{blocks_list}' },
  { label: '训练刺激', labelEn: 'Stimulus', token: '{stimulus}' },
  { label: 'AI短评', labelEn: 'AI Note', token: '{ai_comment}' },
];

export function ConnectionsView({ appState, localDevAvailable = false, stravaClientId, stravaAtCapacity = false, icuOauth, onStateRefresh, onOpenPro, onGoLibrary }: ConnectionsViewProps) {
  const { isEn, pick } = useI18n();
  const defaultTemplate = isEn ? DEFAULT_CUSTOM_TEMPLATE_EN : DEFAULT_CUSTOM_TEMPLATE;
  const templateStarters = useMemo(
    () => (isEn ? CUSTOM_TEMPLATE_STARTERS_EN : CUSTOM_TEMPLATE_STARTERS),
    [isEn]
  );
  const [settings, setSettings] = useState<StravaWritebackSettings>(appState.stravaWritebackSettings);
  const [customTemplateDraft, setCustomTemplateDraft] = useState<string>(
    appState.stravaWritebackSettings.customTemplate || defaultTemplate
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
  const [showStravaCapGuide, setShowStravaCapGuide] = useState(false);
  const [showZwiftExportGuide, setShowZwiftExportGuide] = useState(false);
  const [showStravaArchiveGuide, setShowStravaArchiveGuide] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fitFileInputRef = useRef<HTMLInputElement>(null);
  const fitSectionRef = useRef<HTMLDivElement>(null);
  const stravaGuideDialogRef = useRef<HTMLDialogElement>(null);
  const customTplTextareaRef = useRef<HTMLTextAreaElement>(null);
  const customDirtyRef = useRef(false);
  const customSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewSeqRef = useRef(0);

  const isPro = appState.profile.membership === 'pro' || appState.profile.membership === 'pro_race';
  const icuConnected = icuOauth.connected || appState.connections.icu.connected;
  const icuSkippedStravaStubs = appState.connections.icu.skippedStravaStubs ?? 0;
  const icuZwiftDirectSync = appState.connections.icu.zwiftDirectSync ?? null;
  const hasZwiftDirectRides = appState.activities.some((a) => a.originProvider === 'icu_zwift');
  const hasVirtualRides = appState.activities.some((a) => a.sportType === 'VirtualRide');
  const zwiftOrVirtualCount = appState.activities.filter(
    (a) => a.originProvider === 'icu_zwift' || a.sportType === 'VirtualRide'
  ).length;

  useEffect(() => {
    if (!customDirtyRef.current && !appState.stravaWritebackSettings.customTemplate) {
      setCustomTemplateDraft((prev) =>
        prev === DEFAULT_CUSTOM_TEMPLATE || prev === DEFAULT_CUSTOM_TEMPLATE_EN ? defaultTemplate : prev
      );
    }
  }, [defaultTemplate, appState.stravaWritebackSettings.customTemplate]);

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

  useEffect(() => {
    const dialog = stravaGuideDialogRef.current;
    if (!dialog) return;
    if (showStravaArchiveGuide && !dialog.open) dialog.showModal();
    else if (!showStravaArchiveGuide && dialog.open) dialog.close();
  }, [showStravaArchiveGuide]);

  const openStravaArchiveGuide = (source: string) => {
    analytics.track('strava_archive_guide_open', { source });
    setShowStravaArchiveGuide(true);
  };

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
    analytics.track('strava_template_token_insert', { token });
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
          ? pick(
              `已成功写入 Strava 活动「${selectedActivity.name}」的简介（原手写文案完整保留）`,
              `Updated Strava description for "${selectedActivity.name}" (your original notes were preserved).`
            )
          : pick(
              `该 Strava 活动简介已是当前模板最新版本，无需重复写入`,
              `This Strava activity description is already up to date with the current template.`
            ),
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

  const handleStravaConnect = async () => {
    if (!appState.connections.strava.connected) {
      let atCap = Boolean(stravaAtCapacity);
      if (!stravaAtCapacity) {
        const liveHealth = await apiClient.getHealth().catch(() => null);
        if (liveHealth?.oauth?.stravaAtCapacity) atCap = true;
      }
      if (atCap) {
        analytics.track('strava_capacity_intercept', { surface: 'connections' });
        setShowStravaCapGuide(true);
        return;
      }
    }
    const clientId = stravaClientId || (import.meta as any).env?.VITE_STRAVA_CLIENT_ID;
    analytics.trackImmediate('auth_click_strava', { surface: 'connections', configured: Boolean(clientId) });
    if (!clientId) {
      setStatusMsg({
        type: 'err',
        text: pick(
          '请先在 .env 配置 STRAVA_CLIENT_ID 与服务端 STRAVA_CLIENT_SECRET。',
          'Please configure STRAVA_CLIENT_ID and server-side STRAVA_CLIENT_SECRET in .env first.'
        ),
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
              preErrors.push({
                name: f.name,
                detail: pick('压缩包内未找到 .fit / .fit.gz 文件', 'No .fit / .fit.gz files found inside ZIP'),
              });
            }
          } catch (err: any) {
            preErrors.push({ name: f.name, detail: err?.message || pick('ZIP 解压失败', 'ZIP extraction failed') });
          }
        } else if (/\.fit(?:\.gz)?$/i.test(f.name)) {
          queue.push(f);
        } else {
          preErrors.push({
            name: f.name,
            detail: pick('仅支持 .fit / .fit.gz 或 .zip 格式', 'Only .fit, .fit.gz, or .zip files are supported'),
          });
        }
      }

      if (queue.length === 0) {
        setStatusMsg({
          type: 'err',
          text:
            preErrors[0]?.detail ||
            pick(
              '未检测到可解析的 .fit 文件，请重新选择 .fit / .fit.gz 或 .zip 压缩包',
              'No parseable .fit files found. Please select .fit, .fit.gz, or .zip files.'
            ),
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
        skipped: 0,
        noPowerCount: 0,
        errors: preErrors.length,
        zipExtractedInfo:
          zipCount > 0
            ? pick(
                `已从 ${zipCount} 个 .zip 压缩包提取 ${zipFitCount} 个 .fit 历史记录（本地解压，并发解析）`,
                `Extracted ${zipFitCount} .fit ride${zipFitCount === 1 ? '' : 's'} from ${zipCount} .zip archive${zipCount === 1 ? '' : 's'} (local unzip, parallel parse)`
              )
            : undefined,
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
              const res = await apiClient.uploadFitFile(cur, { skipBenchmark: isBatch, batch: isBatch });
              if (res.skipped) {
                progress.skipped++;
                const skipLabel =
                  res.skipReason === 'fit_non_cycling'
                    ? pick('已跳过 · 非骑行运动', 'Skipped · Non-cycling')
                    : res.skipReason === 'fit_too_short'
                      ? pick('已跳过 · <10s 碎片', 'Skipped · <10s fragment')
                      : pick('已跳过 · 配置/课表', 'Skipped · Config / workout');
                progress.items.push({ name: cur.name, status: 'skipped', detail: skipLabel });
              } else if (res.duplicate) {
                progress.duplicates++;
                progress.items.push({
                  name: cur.name,
                  status: 'duplicate',
                  detail: pick('已存在 · SHA 去重', 'Exists · Deduplicated'),
                });
              } else if (res.activity) {
                const np = Math.round(res.activity.npWatts || 0);
                if (np <= 0) progress.noPowerCount++;
                const metricTag =
                  np > 0
                    ? `${np}W NP`
                    : res.activity.avgHr
                      ? pick(`心率 ${res.activity.avgHr}bpm`, `HR ${res.activity.avgHr} bpm`)
                      : pick(`${res.activity.distanceKm || 0}km 里程`, `${res.activity.distanceKm || 0} km ride`);
                if ((res.added || 0) > 0) {
                  progress.added++;
                  progress.items.push({
                    name: cur.name,
                    status: 'added',
                    detail: pick(`新增 · ${metricTag}`, `Added · ${metricTag}`),
                  });
                } else {
                  progress.updated++;
                  progress.items.push({
                    name: cur.name,
                    status: 'updated',
                    detail: pick(`更新 · ${metricTag}`, `Updated · ${metricTag}`),
                  });
                }
              }
            } catch (err: any) {
              const errCat = analytics.classifyError(err);
              if (errCat === 'fit_too_short' || errCat === 'fit_non_activity' || errCat === 'fit_non_cycling') {
                progress.skipped++;
                const skipLabel =
                  errCat === 'fit_non_cycling'
                    ? pick('已跳过 · 非骑行运动', 'Skipped · Non-cycling')
                    : errCat === 'fit_too_short'
                      ? pick('已跳过 · <10s 碎片', 'Skipped · <10s fragment')
                      : pick('已跳过 · 配置/课表', 'Skipped · Config / workout');
                progress.items.push({ name: cur.name, status: 'skipped', detail: skipLabel });
              } else {
                progress.errors++;
                const shortErr = String(err?.message || pick('解析失败', 'Parse failed'))
                  .replace(/^FIT 解析失败:\s*/, '')
                  .slice(0, 26);
                progress.items.push({ name: cur.name, status: 'error', detail: shortErr });
              }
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
          skipped: progress.skipped,
          noPowerCount: progress.noPowerCount,
          errors: progress.errors,
        },
        Date.now() - startedAt
      );
      onStateRefresh();

      if (progress.added + progress.updated > 0) {
        const noPowerHint =
          progress.noPowerCount > 0
            ? pick(
                `；含 ${progress.noPowerCount} 场无功率心率/里程记录（已计入训练量与热量消耗）`,
                `; includes ${progress.noPowerCount} HR/GPS ride${progress.noPowerCount === 1 ? '' : 's'} without power (counted toward volume & kcal)`
              )
            : '';
        setStatusMsg({
          type: 'ok',
          text: isEn
            ? `Import complete: ${progress.added} added${progress.updated ? `, ${progress.updated} updated` : ''}${progress.duplicates ? `, ${progress.duplicates} duplicates skipped` : ''}${progress.skipped ? `, ${progress.skipped} non-cycling/short skipped` : ''}${progress.errors ? `, ${progress.errors} failed` : ''} (dates normalized${noPowerHint}).`
            : `导入完成：新增 ${progress.added} 场${progress.updated ? `、更新 ${progress.updated} 场` : ''}${progress.duplicates ? `、去重跳过 ${progress.duplicates} 场` : ''}${progress.skipped ? `、自动过滤碎片/非骑行 ${progress.skipped} 个` : ''}${progress.errors ? `、损坏 ${progress.errors} 个` : ''}（已校准 UTC+8 日期${noPowerHint}）`,
        });
      } else if (progress.duplicates > 0) {
        setStatusMsg({
          type: 'ok',
          text: pick(
            `全部 ${progress.duplicates} 个骑行文件已在你的历史记录中（已自动按文件指纹去重，无需重复导入）。`,
            `All ${progress.duplicates} ride file${progress.duplicates === 1 ? '' : 's'} are already in your history (automatically deduplicated by SHA hash).`
          ),
        });
      } else if (progress.skipped > 0 && progress.errors === 0) {
        setStatusMsg({
          type: 'ok',
          text: pick(
            `已扫描 ${progress.skipped} 个文件，均为非骑行运动或 <10 秒误触碎片，已自动过滤。`,
            `Scanned ${progress.skipped} file${progress.skipped === 1 ? '' : 's'} — all were non-cycling activities or <10s fragments and were skipped.`
          ),
        });
      } else {
        setStatusMsg({
          type: 'err',
          text:
            progress.items.find((x) => x.status === 'error')?.detail ||
            pick(
              '文件解析失败，请确认上传的是有效的码表 .fit / .zip 文件。',
              'Failed to parse file(s). Please verify these are valid bike-computer .fit / .zip exports.'
            ),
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
          ? pick(
              `Intervals.icu 已连接（${res.athleteName} · FTP ${res.ftp}W · 体重 ${res.weightKg}kg），正在后台加速同步近 1 年骑行与 1Hz 功率流…`,
              `Intervals.icu connected (${res.athleteName} · FTP ${res.ftp}W · ${res.weightKg} kg). Syncing the past 365 days & 1Hz power streams in the background…`
            )
          : pick(
              `Intervals.icu 已连接（${res.athleteName} · FTP ${res.ftp}W · 体重 ${res.weightKg}kg），已同步 ${res.sync.fetched} 场近 1 年骑行（解析 ${res.sync.streamFetched} 场峰值 1Hz 功率流）`,
              `Intervals.icu connected (${res.athleteName} · FTP ${res.ftp}W · ${res.weightKg} kg). Synced ${res.sync.fetched} rides from the last 365 days (${res.sync.streamFetched} 1Hz power streams parsed).`
            ),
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
      const latestDate: string | null = res.sync.latestDate || null;
      const staleDays: number = Number(res.sync.staleDays || 0);
      if (res.sync.added === 0 && res.sync.streamFetched === 0 && res.sync.fetched > 0 && latestDate && staleDays >= 14) {
        setStatusMsg({
          type: 'ok',
          text: pick(
            `Intervals.icu 已同步全部 ${res.sync.fetched} 场近 1 年骑行（最新日期 ${latestDate}，距今 ${staleDays} 天暂无更新）。若之后仍有骑行，请检查 Intervals.icu 账户内 Garmin / 高驰 / Wahoo / Zwift 自动同步是否已断开，或在下方直接批量上传 .FIT 补全。`,
            `Synced all ${res.sync.fetched} rides on Intervals.icu (latest: ${latestDate}, ${staleDays} days ago). If you have newer rides, check your Garmin / COROS / Wahoo / Zwift link inside Intervals.icu or batch-upload .FIT files below.`
          ),
        });
      } else {
        setStatusMsg({
          type: 'ok',
          text: isEn
            ? `Intervals.icu sync complete: fetched ${res.sync.fetched} rides (${
                res.sync.added > 0 ? `${res.sync.added} new, ` : ''
              }${res.sync.streamFetched} new 1Hz streams parsed, ${res.sync.totalReal} total rides${
                latestDate ? `, latest ${latestDate}` : ''
              }).`
            : `Intervals.icu 同步完成：拉取 ${res.sync.fetched} 场近 1 年骑行（${
                res.sync.added > 0 ? `新增 ${res.sync.added} 场，` : ''
              }新增解析 ${res.sync.streamFetched} 场峰值 1Hz 功率流，当前共 ${res.sync.totalReal} 场真实记录${
                latestDate ? `，最新 ${latestDate}` : ''
              }）`,
        });
      }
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
        text: pick(
          `Strava 同步完成：拉取 ${res.sync.fetched} 场近 1 年骑行（新增解析 ${res.sync.streamFetched} 场峰值 1Hz 功率流，当前共 ${res.sync.totalReal} 场真实记录）`,
          `Strava sync complete: fetched ${res.sync.fetched} rides (${res.sync.streamFetched} new 1Hz streams parsed, ${res.sync.totalReal} total rides).`
        ),
      });
    } catch (e: any) {
      analytics.track('sync_complete', { provider: 'strava', surface: 'connections', ok: false }, Date.now() - startedAt);
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setSyncingStrava(false);
    }
  };

  const handleLocalDevSync = async () => {
    analytics.track('sync_local_dev_click', { surface: 'connections' });
    setSyncingLocal(true);
    setStatusMsg(null);
    try {
      const res = await apiClient.syncLocalDevCredentials();
      onStateRefresh();
      const parts: string[] = [];
      if (res.results.icu?.connected) {
        parts.push(
          pick(
            `ICU 已同步 ${res.results.icu.fetched} 场（${res.results.icu.streamFetched} 场功率流）`,
            `ICU synced ${res.results.icu.fetched} rides (${res.results.icu.streamFetched} streams)`
          )
        );
      } else if (res.results.icu?.error) {
        parts.push(`ICU: ${res.results.icu.error}`);
      }
      if (res.results.strava?.connected) {
        parts.push(
          pick(
            `Strava 已同步 ${res.results.strava.fetched} 场（${res.results.strava.streamFetched} 场功率流）`,
            `Strava synced ${res.results.strava.fetched} rides (${res.results.strava.streamFetched} streams)`
          )
        );
      } else if (res.results.strava?.error) {
        parts.push(`Strava: ${res.results.strava.error}`);
      }
      setStatusMsg({
        type: 'ok',
        text: pick(`真实数据同步完成：${parts.join(' ｜ ')}`, `Local sync complete: ${parts.join(' | ')}`),
      });
    } catch (e: any) {
      setStatusMsg({ type: 'err', text: e.message });
    } finally {
      setSyncingLocal(false);
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      {localDevAvailable && (appState.isDemoData || !appState.connections.icu.connected || !appState.connections.strava.connected) && (
        <section className="bg-white rounded-[20px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#18181B]">
              {pick('本机已配置 Intervals.icu / Strava 凭据', 'Local Intervals.icu / Strava credentials detected')}
            </h2>
            <p className="text-xs text-[#71717A] mt-0.5">
              {pick('一键拉取近 1 年真实骑行与 1Hz 功率流', 'Pull the last 365 days of rides and 1Hz power streams in one click')}
            </p>
          </div>
          <button
            type="button"
            disabled={syncingLocal}
            onClick={handleLocalDevSync}
            className="btn-primary px-4 py-2 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-50"
          >
            {syncingLocal ? pick('同步中…', 'Syncing…') : pick('同步近 1 年数据', 'Sync Last 365 Days')}
          </button>
        </section>
      )}

      {statusMsg && (
        <div
          className={`px-4 py-3 rounded-[14px] text-xs ${
            statusMsg.type === 'ok'
              ? 'bg-white text-[#18181B]'
              : 'bg-[#FEF2F0] text-[#B42318]'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Quiet top bar with quick jump to Data Sync FAQ */}
      <div className="flex items-center justify-between gap-3 flex-wrap px-0.5">
        <p className="text-xs text-[#71717A]">
          {isEn ? (
            <>
              Recommended: connect <strong className="text-[#18181B] font-medium">Intervals.icu</strong> to auto-sync Garmin, COROS, Wahoo &amp; Zwift, or batch-upload <strong className="text-[#18181B] font-medium">.FIT / .ZIP</strong>
            </>
          ) : (
            <>
              优先推荐通过 <strong className="text-[#18181B] font-medium">Intervals.icu</strong> 自动汇聚 Garmin / 高驰 / Wahoo / Zwift，或直接批量传 <strong className="text-[#18181B] font-medium">.FIT / .ZIP</strong>
            </>
          )}
        </p>
        <a
          href="#sync-faq"
          onClick={() => analytics.track('sync_faq_action', { action: 'top_jump_link' })}
          className="text-xs font-medium text-[#D94E1F] hover:underline shrink-0"
        >
          {pick('同步遇到问题？查看常见解答 ↓', 'Sync issues? View FAQ ↓')}
        </a>
      </div>

      {/* Primary Hubs: ICU + Strava + Zwift — borderless pure white gallery sheets */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5 sm:gap-6">
        <div className="bg-white rounded-[20px] p-6 sm:p-7 flex flex-col justify-between gap-5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <img
                src="/brand/devices/intervals.png"
                alt="Intervals.icu"
                className="w-7 h-7 rounded-[7px] object-cover shrink-0"
              />
              <div className="flex items-baseline gap-2">
                <h2 className="text-base font-semibold text-[#18181B] tracking-tight">Intervals.icu</h2>
                <span className="text-[11px] text-[#A1A1AA]">{pick('双向同步', '2-Way Sync')}</span>
              </div>
            </div>
            {icuConnected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={syncingIcu}
                  onClick={handleSyncIcu}
                  className="btn-surface h-9 px-4 rounded-[10px] text-[13px] font-medium disabled:opacity-50"
                >
                  {syncingIcu ? pick('同步中…', 'Syncing…') : pick('同步骑行', 'Sync Rides')}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (
                      !window.confirm(
                        pick(
                          '确定断开 Intervals.icu 连接吗？已同步到本地的历史骑行不会被删除。',
                          'Disconnect Intervals.icu? Your already-synced rides will remain in your account.'
                        )
                      )
                    ) {
                      return;
                    }
                    analytics.track('provider_disconnect', { provider: 'icu' });
                    await icuOauth.disconnect();
                    onStateRefresh();
                  }}
                  className="h-9 px-2.5 rounded-[10px] text-[13px] text-[#71717A] hover:text-[#18181B] transition-colors"
                >
                  {pick('断开', 'Disconnect')}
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
                  className="btn-surface h-9 px-3.5 rounded-[10px] text-[13px] font-medium"
                >
                  API Key
                </button>
                <button
                  type="button"
                  onClick={() => {
                    analytics.trackImmediate('auth_click_icu', { surface: 'connections' });
                    icuOauth.connect();
                  }}
                  className="btn-primary h-9 px-4 rounded-[10px] text-[13px] font-medium"
                >
                  {pick('OAuth 连接', 'Connect OAuth')}
                </button>
              </div>
            )}
          </div>

          {showApiKeyBox && !icuConnected && (
            <div className="p-3.5 rounded-xl bg-[#F7F7F5] space-y-2 text-xs">
              <div className="text-[11px] text-[#71717A]">Intervals.icu → Settings → Developer Settings → API Key</div>
              <div className="flex gap-2 flex-wrap">
                <input
                  type="password"
                  value={icuApiKeyInput}
                  onChange={(e) => setIcuApiKeyInput(e.target.value)}
                  placeholder="API Key"
                  className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                />
                <input
                  type="text"
                  value={icuAthleteIdInput}
                  onChange={(e) => setIcuAthleteIdInput(e.target.value)}
                  placeholder={pick('Athlete ID（选填）', 'Athlete ID (optional)')}
                  className="w-36 px-2.5 py-1.5 rounded-lg bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                />
                <button
                  type="button"
                  disabled={syncingIcu || !icuApiKeyInput.trim()}
                  onClick={handleConnectIcuKey}
                  className="btn-primary px-3.5 py-1.5 rounded-lg font-medium disabled:opacity-50"
                >
                  {syncingIcu ? pick('验证中…', 'Verifying…') : pick('连接', 'Connect')}
                </button>
              </div>
            </div>
          )}

          <div className="text-xs text-[#A1A1AA] pt-4 border-t border-[#F3F3F0] flex items-center justify-between gap-2 flex-wrap">
            {icuConnected ? (
              <>
                <span className="inline-flex items-center gap-2 text-[#18181B] font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                  {icuOauth.athlete?.name || appState.connections.icu.athleteName}
                  <span className="text-[#A1A1AA] font-normal">
                    · {appState.connections.icu.authType === 'api_key' ? 'API Key' : 'OAuth'}
                  </span>
                </span>
                {icuZwiftDirectSync === true || hasZwiftDirectRides ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-[#15803D]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                    {pick('Zwift 直连已开启', 'Zwift direct sync on')}
                  </span>
                ) : icuZwiftDirectSync === false ? (
                  <a
                    href="https://intervals.icu/settings"
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => analytics.track('icu_zwift_guide_click', { action: 'card_footer_link' })}
                    className="text-[11px] text-[#71717A] hover:text-[#D94E1F] transition-colors"
                  >
                    {pick('ICU 开启 Zwift 直连 ↗', 'Enable Zwift direct on ICU ↗')}
                  </a>
                ) : null}
              </>
            ) : (
              <span>
                {pick(
                  'Garmin / 高驰 / Wahoo / Zwift 用户推荐通过 ICU 自动汇聚',
                  'Best for Garmin, COROS, Wahoo & Zwift — auto-aggregates rides & workouts'
                )}
              </span>
            )}
          </div>
          {icuOauth.error && <div className="text-xs text-[#D94E1F]">{icuOauth.error}</div>}
        </div>

        <div className="bg-white rounded-[20px] p-6 sm:p-7 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-baseline gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-[#18181B] tracking-tight">Strava</h2>
              {!appState.connections.strava.connected && stravaAtCapacity ? (
                <span className="text-[11px] font-medium text-[#D94E1F]">
                  {pick('首批 10/10 名额已满 · 官方扩容审核中', 'Initial 10/10 slots full · Expansion under review')}
                </span>
              ) : (
                <span className="text-[11px] text-[#A1A1AA]">{pick('骑行与回写', 'Rides & Writeback')}</span>
              )}
            </div>
            {appState.connections.strava.connected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={syncingStrava}
                  onClick={handleSyncStrava}
                  className="btn-surface h-9 px-4 rounded-[10px] text-[13px] font-medium disabled:opacity-50"
                >
                  {syncingStrava ? pick('同步中…', 'Syncing…') : pick('同步骑行', 'Sync Rides')}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (
                      stravaAtCapacity &&
                      !window.confirm(
                        pick(
                          '当前 Strava 官方 10/10 直连名额已满（扩容审核中），断开后在审核通过前可能无法重新绑定，确定要断开吗？',
                          "Strava's initial 10/10 direct-connect slots are currently full (expansion under review). If you disconnect now, you may not be able to reconnect until Strava approves higher capacity. Disconnect anyway?"
                        )
                      )
                    ) {
                      return;
                    }
                    analytics.track('provider_disconnect', { provider: 'strava' });
                    await apiClient.disconnectStrava();
                    onStateRefresh();
                  }}
                  className="h-9 px-2.5 rounded-[10px] text-[13px] text-[#71717A] hover:text-[#18181B] transition-colors"
                >
                  {pick('断开', 'Disconnect')}
                </button>
              </div>
            ) : (
              <ConnectWithStravaButton onClick={handleStravaConnect} />
            )}
          </div>

          {!appState.connections.strava.connected && (showStravaCapGuide || stravaAtCapacity) ? (
            <div
              role="status"
              className={`rounded-2xl p-3.5 space-y-2.5 text-xs ${
                showStravaCapGuide ? 'bg-[#FFF8F5] ring-1 ring-[#F3DFD6]' : 'bg-[#F7F7F5]'
              }`}
            >
              <p className="text-[#52525B] leading-relaxed">
                {isEn ? (
                  <>
                    <strong className="text-[#18181B] font-semibold">Why is direct connect paused?</strong> Strava caps newly launched apps at{' '}
                    <strong className="text-[#18181B]">10 athletes</strong> by default (10/10 slots are filled while our quota expansion review is in queue). No need to wait — import your full history now:
                  </>
                ) : (
                  <>
                    <strong className="text-[#18181B] font-semibold">为什么暂时无法直连？</strong> Strava 官方对新上线应用默认限制最多{' '}
                    <strong className="text-[#18181B]">10 位</strong> 骑友授权（当前 10/10 已满，官方扩容审核排队中，直接跳转会触发 Strava 报错）。无需等待，用以下方式即可完整导入：
                  </>
                )}
              </p>
              <p className="text-[11px] text-[#71717A] leading-relaxed">
                {pick(
                  '室内骑行提示：可通过 Zwift → Garmin Connect → Intervals.icu（或直接在 ICU 开启 Zwift 直连）绕开 Strava 转发限制。',
                  'Tip for Zwift riders: routing Zwift → Garmin Connect → Intervals.icu (or enabling Zwift direct sync on ICU) bypasses Strava relay limits automatically.'
                )}
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('strava_capacity_fallback_click', {
                      surface: 'connections',
                      action: 'upload_fit_zip',
                    });
                    fitSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    fitFileInputRef.current?.click();
                  }}
                  className="btn-primary px-3 py-1.5 rounded-lg text-xs font-medium"
                >
                  {pick('导入码表 .FIT / Strava 导出 .ZIP', 'Import .FIT / Strava .ZIP')}
                </button>
                <button
                  type="button"
                  onClick={() => openStravaArchiveGuide('strava_cap_card')}
                  className="btn-surface px-3 py-1.5 rounded-lg text-xs font-medium bg-white"
                >
                  {pick('查看 Strava .ZIP 导出图解', 'Strava .ZIP Export Guide')}
                </button>
                {!icuConnected ? (
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('strava_capacity_fallback_click', {
                        surface: 'connections',
                        action: 'connect_icu',
                      });
                      icuOauth.connect();
                    }}
                    className="btn-surface px-3 py-1.5 rounded-lg text-xs font-medium bg-white"
                  >
                    {pick('连接 Intervals.icu（无上限）', 'Connect Intervals.icu (Unlimited)')}
                  </button>
                ) : (
                  <a
                    href="https://intervals.icu/settings"
                    target="_blank"
                    rel="noreferrer"
                    onClick={() =>
                      analytics.track('strava_capacity_fallback_click', {
                        surface: 'connections',
                        action: 'icu_bind_device',
                      })
                    }
                    className="btn-surface px-3 py-1.5 rounded-lg text-xs font-medium bg-white"
                  >
                    {pick('去 Intervals.icu 绑码表直连 ↗', 'Link Devices on Intervals.icu ↗')}
                  </a>
                )}
              </div>
            </div>
          ) : (
            !appState.connections.strava.connected && (
              <p className="text-xs text-[#A1A1AA]">
                {pick(
                  '官方扩容审核中 · 若遇名额上限请优先用 Intervals.icu 或导入 .FIT',
                  'Quota expansion pending · Use Intervals.icu or .FIT upload if Strava reaches its slot cap'
                )}
              </p>
            )
          )}

          <div className="text-xs text-[#A1A1AA] pt-3.5 border-t border-[#F3F3F0] flex items-center justify-between gap-2 flex-wrap">
            {appState.connections.strava.connected ? (
              <span className="inline-flex items-center gap-2 text-[#18181B] font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                {appState.connections.strava.athleteName || pick('Strava 骑友', 'Strava Athlete')}
              </span>
            ) : (
              <span>
                {stravaAtCapacity
                  ? pick('排队扩容中（已保护免跳 403）', 'Waitlist active (403 redirect guarded)')
                  : pick('未连接', 'Not connected')}
              </span>
            )}
            <PoweredByStravaBadge compact />
          </div>
        </div>

        {/* Zwift Dedicated Connection & Export Guide Card */}
        <div className="bg-white rounded-[20px] p-6 sm:p-7 flex flex-col justify-between gap-4 md:col-span-2 xl:col-span-1">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-3">
                <img
                  src="/brand/devices/zwift.png"
                  alt="Zwift"
                  className="w-7 h-7 rounded-[7px] object-cover shrink-0"
                />
                <div className="flex items-baseline gap-2">
                  <h2 className="text-base font-semibold text-[#18181B] tracking-tight">Zwift</h2>
                  <span className="text-[11px] text-[#A1A1AA]">
                    {pick('历史导出 / 课表', 'Export & .ZWO')}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-expanded={showZwiftExportGuide}
                  onClick={() => {
                    analytics.track('zwift_export_guide_toggle', { open: !showZwiftExportGuide });
                    setShowZwiftExportGuide((v) => !v);
                  }}
                  className="btn-surface h-9 px-3.5 rounded-[10px] text-[13px] font-medium"
                >
                  {showZwiftExportGuide
                    ? pick('收起指引', 'Hide Guide')
                    : pick('导出指引', 'Export Guide')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('zwift_upload_click', { surface: 'connections_hub' });
                    fitSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    window.setTimeout(() => fitFileInputRef.current?.click(), 180);
                  }}
                  className="btn-primary h-9 px-3.5 rounded-[10px] text-[13px] font-medium"
                >
                  {pick('传 .FIT/.ZIP', 'Upload')}
                </button>
              </div>
            </div>

            {showZwiftExportGuide ? (
              <div className="rounded-2xl bg-[#F7F7F5] p-3.5 space-y-2.5 text-xs text-[#52525B] leading-relaxed">
                <div>
                  <div className="font-semibold text-[#18181B]">
                    {pick('1. 电脑骑 Zwift · 本地文件夹直导（最快）', '1. Mac / Windows · Local Activities Folder (Fastest)')}
                  </div>
                  <p className="mt-0.5 text-[11.5px]">
                    {pick(
                      'Mac 打开「访达 → 文稿 → Zwift → Activities」，Windows 打开「文档 → Zwift → Activities」，全选 .fit（或右键压缩为 .zip）拖入下方批量上传即可。',
                      'Open Documents/Zwift/Activities on Mac or Windows, select all .fit files (or zip the folder), and drop them into the batch uploader below.'
                    )}
                  </p>
                </div>
                <div className="pt-2 border-t border-[#EAEAE4]">
                  <div className="font-semibold text-[#18181B]">
                    {pick('2. iPad / Apple TV · 从 Strava 导全量 .ZIP', '2. iPad / Apple TV · Bulk Strava .ZIP Archive')}
                  </div>
                  <p className="mt-0.5 text-[11.5px]">
                    {pick(
                      '电脑登 strava.com → 右上角头像 → Settings → My Account → 底部 Get Started → 第 2 步 Request Your Archive。收到邮件压缩包不用解压，整个 .zip 直接拖进来自动解 .fit/.fit.gz。',
                      'On strava.com go to Settings → My Account → Download or Delete Your Account → Get Started → Request Your Archive. Drop the received .zip straight here without unzipping.'
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => openStravaArchiveGuide('zwift_card_guide')}
                    className="mt-2 w-full rounded-xl overflow-hidden bg-white border border-[#EAEAE4] hover:border-[#D94E1F]/50 transition-colors text-left group"
                  >
                    <img
                      src="/guides/strava-archive-export.png"
                      alt={pick('Strava 一键导出 .ZIP 4 步图解', '4-Step Strava .ZIP Export Guide')}
                      loading="lazy"
                      className="w-full h-auto block"
                    />
                    <div className="px-2.5 py-1.5 text-[11px] font-medium text-[#D94E1F] group-hover:underline">
                      {pick('点击放大查看 4 步导出图解 / 保存图片 →', 'Tap to enlarge 4-step visual guide →')}
                    </div>
                  </button>
                </div>
                <div className="pt-2 border-t border-[#EAEAE4]">
                  <div className="font-semibold text-[#18181B]">
                    {pick('3. 今后新骑 · Intervals.icu 自动同步', '3. Future Rides · Intervals.icu Direct Sync')}
                  </div>
                  <p className="mt-0.5 text-[11.5px]">
                    {pick(
                      '在 Intervals.icu Settings 授权 Zwift 自动同步后续新活动（注：ICU 里点 Zwift「下载历史数据」常因接口限制报错，历史请用方式 1 或 2）。',
                      'Connect Zwift inside Intervals.icu Settings for automatic future rides (note: downloading old Zwift history in ICU often errors due to API limits — use method 1 or 2 for history).'
                    )}
                  </p>
                </div>
                {onGoLibrary && (
                  <button
                    type="button"
                    onClick={onGoLibrary}
                    className="pt-1 text-[11.5px] font-medium text-[#D94E1F] hover:underline"
                  >
                    {pick('去课表库导出 .ZWO 放进 Zwift/Workouts →', 'Export .ZWO workouts for Zwift/Workouts →')}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-[#71717A] leading-relaxed">
                  {pick(
                    'Mac/Windows 历史文件在 Documents/Zwift/Activities（iPad/ATV 可从 Strava 导全量 .ZIP 直接拖入），点「导出指引」看详细步骤。',
                    'Find desktop history in Documents/Zwift/Activities (or upload a Strava .ZIP archive for iPad/Apple TV). Tap Export Guide for step-by-step paths.'
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => openStravaArchiveGuide('zwift_card_collapsed')}
                  className="text-xs font-medium text-[#D94E1F] hover:underline"
                >
                  {pick('看图学：Strava 一键导出 Zwift & 全部历史 (.ZIP) →', 'Visual Guide: Export Zwift & Strava History (.ZIP) →')}
                </button>
              </div>
            )}
          </div>

          <div className="text-xs text-[#A1A1AA] pt-3.5 border-t border-[#F3F3F0] flex items-center justify-between gap-2 flex-wrap">
            {zwiftOrVirtualCount > 0 ? (
              <span className="inline-flex items-center gap-2 text-[#18181B] font-medium num-tabular">
                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                {pick(`已导入 ${zwiftOrVirtualCount} 场虚拟/Zwift 骑行`, `${zwiftOrVirtualCount} virtual/Zwift rides imported`)}
              </span>
            ) : (
              <span>{pick('支持 .FIT / .FIT.GZ / .ZIP 批量导入', 'Supports batch .FIT / .FIT.GZ / .ZIP')}</span>
            )}
            <span className="text-[11px] text-[#A1A1AA]">.ZWO / .MRC</span>
          </div>
        </div>
      </section>

      {icuConnected && appState.activities.length === 0 && icuSkippedStravaStubs > 0 ? (
        <StravaStubNoticeCard
          skippedStravaStubs={icuSkippedStravaStubs}
          surface="connections"
          onTriggerUpload={() => fitFileInputRef.current?.click()}
          onConnectStrava={
            !appState.connections.strava.connected && !stravaAtCapacity ? handleStravaConnect : undefined
          }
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

      {shouldShowIcuZwiftDirectGuide({
        icuConnected,
        zwiftDirectSync: icuZwiftDirectSync,
        skippedStravaStubs: icuSkippedStravaStubs,
        hasZwiftDirectRides,
        hasVirtualRides,
      }) && (
        <IcuZwiftDirectGuideCard
          userId={appState.profile.id}
          zwiftDirectSync={icuZwiftDirectSync}
          skippedStravaStubs={icuSkippedStravaStubs}
          syncingIcu={syncingIcu}
          onSyncIcu={handleSyncIcu}
        />
      )}

      {/* Unified Batch .FIT / .ZIP Upload & 9-Brand Device Ecosystem Card */}
      <div ref={fitSectionRef}>
        <EcosystemPlatformsGrid
          uploadingFit={uploadingFit}
          batchProgress={batchProgress}
          onUploadFiles={handleBatchFitUpload}
          onGoLibrary={onGoLibrary}
          onOpenStravaZipGuide={() => openStravaArchiveGuide('batch_upload_header')}
          fileInputRef={fitFileInputRef}
        />
      </div>

      {/* Collapsible Data Sync FAQ (Zwift missing, stale date, Strava limit, domestic devices, no-power FIT) */}
      <SyncFaqCard
        icuConnected={icuConnected}
        syncingIcu={syncingIcu}
        onSyncIcu={handleSyncIcu}
        onUploadFit={() => {
          fitSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          window.setTimeout(() => fitFileInputRef.current?.click(), 180);
        }}
      />

      {/* Riduck-style Auto Description Settings — borderless pure white sheet */}
      <section className="bg-white rounded-[20px] p-5 sm:p-8 space-y-6">
        <div className="flex items-center justify-between flex-wrap gap-3 pb-5 border-b border-[#F2F2EE]">
          <div className="flex items-baseline gap-2.5 flex-wrap">
            <h3 className="text-[15px] sm:text-base font-semibold text-[#18181B] tracking-tight">
              {pick('Strava 简介自动战报', 'Strava Auto-Description Reports')}
            </h3>
            {appState.connections.strava.connected && appState.stravaRateLimit?.dailyLimit > 0 && (
              <span className="text-[11px] text-[#A1A1AA] num-tabular">
                {pick(
                  `API 配额 15m ${appState.stravaRateLimit.shortUsage}/${appState.stravaRateLimit.shortLimit} · 日 ${appState.stravaRateLimit.dailyUsage}/${appState.stravaRateLimit.dailyLimit}`,
                  `API quota 15m ${appState.stravaRateLimit.shortUsage}/${appState.stravaRateLimit.shortLimit} · 24h ${appState.stravaRateLimit.dailyUsage}/${appState.stravaRateLimit.dailyLimit}`
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enabled}
            onClick={() => saveWritebackSetting({ enabled: !settings.enabled })}
            className="inline-flex items-center gap-2.5 text-[13px] text-[#52525B] hover:text-[#18181B] cursor-pointer select-none rounded-lg"
          >
            <span>{pick('骑行后自动写入（保留手写原文）', 'Auto-write after rides (preserves your notes)')}</span>
            <span
              className={`inline-flex items-center w-9 h-5 p-0.5 rounded-full transition-colors shrink-0 ${
                settings.enabled ? 'bg-[#D94E1F]' : 'bg-[#DCDCD6]'
              }`}
            >
              <span
                className={`block w-4 h-4 rounded-full bg-white shadow-xs transition-transform ${
                  settings.enabled ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-10">
          <div className="lg:col-span-5 space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  { id: 'compact', title: pick('极简指标', 'Compact'), desc: pick('NP / IF / TSS + 峰值', 'NP / IF / TSS + peaks') },
                  { id: 'detailed', title: pick('详细 + 点评', 'Detailed + AI'), desc: pick('做功块 + AI 短评', 'Work blocks + AI note') },
                  { id: 'climb_blocks', title: pick('爬坡战报', 'Climb Report'), desc: pick('爬升与分段保持', 'Elevation & split holds') },
                  { id: 'social_minimal', title: pick('轻社交打卡', 'Social Summary'), desc: pick('距离爬升 + 消耗', 'Distance, elev & kJ') },
                ] as const
              ).map((tpl) => {
                const active = settings.template === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => saveWritebackSetting({ template: tpl.id })}
                    className={`py-3.5 px-4 rounded-xl text-left ${
                      active ? 'card-selected' : 'card-selectable'
                    }`}
                  >
                    <div className="text-[13px] font-semibold text-[#18181B]">{tpl.title}</div>
                    <div className="text-[11px] text-[#8A8A93] mt-1">{tpl.desc}</div>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => saveWritebackSetting({ template: 'custom', customTemplate: customTemplateDraft })}
                className={`col-span-2 py-3.5 px-4 rounded-xl text-left flex items-center justify-between gap-2 ${
                  settings.template === 'custom' ? 'card-selected' : 'card-selectable'
                }`}
              >
                <div>
                  <div className="text-[13px] font-semibold text-[#18181B]">{pick('自定义模板', 'Custom Template')}</div>
                  <div className="text-[11px] text-[#8A8A93] mt-1">
                    {pick('自由编排文案与变量占位符', 'Build your own layout with variable placeholders')}
                  </div>
                </div>
                <span className="text-xs text-[#71717A] shrink-0">
                  {settings.template === 'custom' ? pick('编辑中', 'Editing') : pick('编辑 →', 'Edit →')}
                </span>
              </button>
            </div>

            {settings.template === 'custom' && (
              <div className="p-4 rounded-2xl bg-[#F7F7F5] space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
                  <span className="font-medium text-[#18181B]">
                    {pick('自定义战报模板', 'Custom Report Template')}
                    {customSaveStatus === 'saving' && (
                      <span className="text-[#A1A1AA] font-normal ml-1.5">{pick('· 保存中…', '· Saving…')}</span>
                    )}
                    {customSaveStatus === 'saved' && (
                      <span className="text-[#15803D] font-normal ml-1.5">{pick('· 已保存', '· Saved')}</span>
                    )}
                  </span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10px] text-[#A1A1AA]">{pick('载入起点:', 'Starter:')}</span>
                    {templateStarters.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          analytics.track('strava_template_starter_select', { starterId: st.id });
                          handleCustomTemplateChange(st.content);
                        }}
                        className="px-2 py-0.5 rounded-md bg-white hover:bg-[#EAEAE4] text-[10px] text-[#71717A] hover:text-[#18181B] transition-colors"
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
                  placeholder={pick('输入自定义战报模板，点击下方变量一键插入…', 'Write your custom template or click a variable below to insert…')}
                  className="w-full px-3 py-2.5 rounded-xl bg-white text-[11px] font-mono leading-relaxed text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/20 resize-y"
                />

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] text-[#A1A1AA]">
                    <span>{pick('点击插入指标变量', 'Click to insert metric variable')}</span>
                    <span className="num-tabular">{customTemplateDraft.length}/800</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {CUSTOM_TEMPLATE_TOKENS.map((item) => (
                      <button
                        key={item.token}
                        type="button"
                        onClick={() => insertCustomToken(item.token)}
                        title={item.token}
                        className="px-2 py-0.5 rounded-md bg-white hover:bg-[#E7E7E1] text-[10px] text-[#52525B] hover:text-[#18181B] transition-colors"
                      >
                        +{isEn ? item.labelEn : item.label}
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
                    ['append', pick('原文下方', 'Below notes')],
                    ['prepend', pick('原文上方', 'Above notes')],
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
                <span>{pick('附 CyclingHub 署名', 'Include CyclingHub signature')}</span>
              </label>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#8C9099]">
                  {loadingActivityNote
                    ? pick('正在读取该场 Strava 原有文案…', 'Loading existing Strava description…')
                    : noteEditedByUser && userNoteInput !== originalStravaNote
                      ? pick('预览模拟文案（实际写入时自动保留线上原文）', 'Simulated preview note (live write preserves original)')
                      : noteMeta.fetchedFromStrava
                        ? originalStravaNote
                          ? pick(
                              `已载入该场 Strava 原有文案${noteMeta.hasExistingReportOnStrava ? '（已剥离旧战报）' : ''}`,
                              `Loaded existing Strava notes${noteMeta.hasExistingReportOnStrava ? ' (previous report stripped)' : ''}`
                            )
                          : pick(
                              `该场 Strava 暂无手写文案${noteMeta.hasExistingReportOnStrava ? '（线上已有战报块）' : ''}`,
                              `No manual notes on this ride${noteMeta.hasExistingReportOnStrava ? ' (existing report detected)' : ''}`
                            )
                        : pick('预览附加文案（可输入文字测试合并排版）', 'Sample note (type to test merged layout)')}
                </span>
                {noteEditedByUser && userNoteInput !== originalStravaNote && (
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('strava_note_restore');
                      setUserNoteInput(originalStravaNote);
                      setNoteEditedByUser(false);
                    }}
                    className="text-[11px] text-[#D94E1F] hover:underline shrink-0"
                  >
                    {pick('恢复该场原文', 'Restore original')}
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
                    ? pick('正在同步该场 Strava 原有简介…', 'Syncing original Strava description…')
                    : noteMeta.fetchedFromStrava
                      ? pick('该场暂无手写简介（可在此输入文字模拟合并预览）…', 'No manual notes yet (type here to simulate merged preview)…')
                      : pick('可输入模拟手写日记测试合并排版…', 'Type sample ride notes to preview layout…')
                }
                className="field w-full px-3.5 py-2.5 rounded-xl text-xs resize-y"
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                value={selectedActivityId}
                onChange={(e) => {
                  analytics.track('strava_preview_ride_change', { activityId: e.target.value });
                  setSelectedActivityId(e.target.value);
                  setWritebackToast(null);
                }}
                className="field flex-1 min-w-0 h-9 pl-3 pr-8.5 rounded-[10px] text-xs"
              >
                {appState.activities
                  .filter((a) => a && typeof a.id === 'string' && typeof a.date === 'string')
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.date} · {(a.name || pick('骑行记录', 'Cycling Ride')).slice(0, 22)}
                    </option>
                  ))}
              </select>
              {appState.connections.strava.connected && selectedActivity?.stravaActivityId && (
                <button
                  type="button"
                  disabled={writingStrava}
                  onClick={handleWriteToStrava}
                  className="btn-primary h-9 px-4 rounded-[10px] font-medium shrink-0 disabled:opacity-50"
                >
                  {writingStrava ? pick('写入中…', 'Writing…') : pick('写入 Strava', 'Write to Strava')}
                </button>
              )}
            </div>
            {writebackToast && (
              <div
                className={`px-3 py-2 rounded-xl text-[11px] ${
                  writebackToast.type === 'ok'
                    ? 'bg-[#F7F7F5] text-[#15803D]'
                    : 'bg-[#FEF2F0] text-[#B42318]'
                }`}
              >
                {writebackToast.text}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 flex flex-col">
            <div className="flex-1 p-5 sm:p-6 rounded-[14px] bg-[#F7F7F5] space-y-3">
              <div className="flex items-center justify-between text-[11px] text-[#A1A1AA]">
                <span>{pick('实时预览', 'Live Preview')}{previewBusy ? pick(' · 更新中…', ' · Updating…') : ''}</span>
                {previewHash && <span className="num-tabular">v.{previewHash.slice(0, 8)}</span>}
              </div>
              <pre className="text-[13px] text-[#3F3F46] whitespace-pre-wrap leading-[1.85] font-sans">
                {previewText ||
                  (appState.activities.length === 0
                    ? pick('同步至少 1 场骑行后可预览战报排版', 'Sync at least 1 ride to preview the report layout')
                    : pick('生成预览中…', 'Generating preview…'))}
              </pre>
            </div>
          </div>
        </div>

        {appState.writebackLogs.length > 0 && (
          <div className="pt-5 border-t border-[#F2F2EE] space-y-2">
            <div className="text-[11px] font-medium text-[#A1A1AA]">{pick('最近回写', 'Recent Writebacks')}</div>
            <div className="divide-y divide-[#F2F2EE] text-xs">
              {appState.writebackLogs.slice(0, 5).map((log) => (
                <div key={log.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0 truncate">
                    <span className="font-medium text-[#18181B]">{log.activityName}</span>
                    <span className="text-[11px] text-[#A1A1AA] ml-2">{log.detail}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-[#71717A]">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          log.status === 'written'
                            ? 'bg-[#22C55E]'
                            : log.status === 'failed'
                              ? 'bg-[#D94E1F]'
                              : 'bg-[#A1A1AA]'
                        }`}
                      />
                      {log.status === 'written'
                        ? pick('已写入', 'Written')
                        : log.status === 'skipped'
                          ? pick('已跳过', 'Skipped')
                          : log.status === 'failed'
                            ? pick('失败', 'Failed')
                            : pick('预览', 'Preview')}
                    </span>
                    <span className="text-[11px] text-[#A1A1AA] num-tabular">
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
      <section className="bg-white rounded-[20px] p-5 sm:p-7 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-bold text-[#111214]">{pick('邮箱与密码登录', 'Email & Password Sign-In')}</h3>
          <span className="text-xs text-[#5E626B] num-tabular">
            {appState.user?.emailMasked || appState.user?.accountMasked || pick('已登录', 'Signed in')}
            {appState.user?.hasPassword ? pick(' · 已设密码', ' · Password set') : ''}
          </span>
        </div>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!bindEmailInput.trim() && !bindPasswordInput.trim()) return;
            setSavingAccount(true);
            setStatusMsg(null);
            try {
              const hasEmailUpdate = Boolean(bindEmailInput.trim());
              const hasPasswordUpdate = Boolean(bindPasswordInput);
              await apiClient.setEmailPassword({
                email: bindEmailInput.trim() || undefined,
                password: bindPasswordInput || undefined,
              });
              analytics.track('account_set_email_password', {
                hasEmailUpdate,
                hasPasswordUpdate,
                ok: true,
              });
              setBindEmailInput('');
              setBindPasswordInput('');
              onStateRefresh();
              setStatusMsg({ type: 'ok', text: pick('登录邮箱 / 密码已更新。', 'Email / password updated.') });
            } catch (err: any) {
              analytics.track('account_set_email_password', { ok: false });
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
            placeholder={
              appState.user?.emailMasked
                ? pick(`更换邮箱（${appState.user.emailMasked}）`, `Change email (${appState.user.emailMasked})`)
                : pick('绑定邮箱地址', 'Link email address')
            }
            className="field flex-1 h-9 px-3.5 rounded-[10px]"
          />
          <input
            type="password"
            minLength={6}
            value={bindPasswordInput}
            onChange={(e) => setBindPasswordInput(e.target.value)}
            placeholder={
              appState.user?.hasPassword
                ? pick('新密码（≥6位）', 'New password (6+ chars)')
                : pick('设置密码（≥6位）', 'Set password (6+ chars)')
            }
            className="field flex-1 h-9 px-3.5 rounded-[10px]"
          />
          <button
            type="submit"
            disabled={savingAccount || (!bindEmailInput.trim() && bindPasswordInput.length < 6)}
            className="btn-surface h-9 px-4 rounded-[10px] font-medium shrink-0 disabled:opacity-45"
          >
            {savingAccount ? pick('保存中…', 'Saving…') : pick('保存', 'Save')}
          </button>
        </form>
      </section>

      {/* Full-Size Strava .ZIP Visual Export Guide Modal */}
      <dialog
        ref={stravaGuideDialogRef}
        {...({ closedby: 'any' } as any)}
        onCancel={(e) => {
          e.preventDefault();
          setShowStravaArchiveGuide(false);
        }}
        onClose={() => {
          if (showStravaArchiveGuide) setShowStravaArchiveGuide(false);
        }}
        onClick={(e) => {
          if (e.target === stravaGuideDialogRef.current) {
            setShowStravaArchiveGuide(false);
          }
        }}
        className="m-auto w-[min(95vw,58rem)] rounded-[22px] border-0 bg-[#F7F7F5] p-0 text-[#18181B] shadow-2xl"
      >
        <div className="px-4 sm:px-6 py-3.5 bg-white border-b border-[#F2F2EE] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-semibold text-[#18181B] truncate">
              {pick('从 Strava 一键导出 Zwift & 全部骑行历史 (.ZIP) 图解', 'Visual Guide: Export Zwift & All Rides from Strava (.ZIP)')}
            </h3>
            <p className="text-[11px] text-[#71717A] mt-0.5">
              {pick('下载官方压缩包后不用解压，直接拖入 CyclingHub 批量解析并去重', 'Drop the downloaded .zip straight into CyclingHub without unzipping')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowStravaArchiveGuide(false)}
            aria-label={pick('关闭', 'Close')}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] shrink-0"
          >
            ✕
          </button>
        </div>

        <div className="p-3 sm:p-5 max-h-[calc(90dvh-7.5rem)] overflow-y-auto">
          <img
            src="/guides/strava-archive-export.png"
            alt={pick('从 Strava 一键导出 Zwift 与全部骑行历史 4 步图解', '4-Step Strava Archive Export Visual Guide')}
            className="w-full h-auto rounded-2xl bg-white shadow-xs select-auto"
          />
        </div>

        <div className="px-4 sm:px-6 py-3 bg-white border-t border-[#F2F2EE] flex items-center justify-between gap-2 flex-wrap text-xs">
          <a
            href="/guides/strava-archive-export.png"
            download="CyclingHub_Strava导出ZIP图解.png"
            className="btn-surface h-9 px-3.5 rounded-[10px] font-medium inline-flex items-center"
          >
            {pick('保存高清图解', 'Save Guide Image')}
          </a>
          <button
            type="button"
            onClick={() => {
              setShowStravaArchiveGuide(false);
              fitSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              window.setTimeout(() => fitFileInputRef.current?.click(), 180);
            }}
            className="btn-primary h-9 px-4 rounded-[10px] font-medium"
          >
            {pick('已有 .ZIP / .FIT？立即导入 →', 'Have .ZIP / .FIT? Import Now →')}
          </button>
        </div>
      </dialog>
    </div>
  );
}
