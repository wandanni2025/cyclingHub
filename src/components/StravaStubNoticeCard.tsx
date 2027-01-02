import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { analytics } from '../services/analytics';
import {
  isDialogOpenCompat,
  safeCloseDialog,
  safeShowModal,
  useDialogCompatOutsideDismiss,
} from '../utils/dialogCompat';
import { supportsDirectoryPicker } from '../utils/zipExtract';
import type { BatchFitProgress } from './EcosystemPlatformsGrid';

function useDialogLightDismissFallback(
  ref: React.RefObject<HTMLDialogElement | null>,
  onDismiss: () => void
) {
  useEffect(() => {
    const dialog = ref.current;
    if (
      !dialog ||
      typeof HTMLDialogElement === 'undefined' ||
      'closedBy' in HTMLDialogElement.prototype
    ) {
      return;
    }
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const handleDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const handleUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) onDismiss();
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', handleDown);
    dialog.addEventListener('pointerup', handleUp);
    return () => {
      dialog.removeEventListener('pointerdown', handleDown);
      dialog.removeEventListener('pointerup', handleUp);
    };
  }, [ref, onDismiss]);
}

export function shouldShowPartialStravaStubNotice(params: {
  icuConnected: boolean;
  stravaConnected: boolean;
  validRides: number;
  skippedStravaStubs: number;
}): boolean {
  const { icuConnected, stravaConnected, validRides, skippedStravaStubs } = params;
  if (!icuConnected || stravaConnected || validRides <= 0 || skippedStravaStubs <= 0) {
    return false;
  }
  const skipRatio = skippedStravaStubs / (validRides + skippedStravaStubs);
  return skippedStravaStubs >= 5 || skipRatio >= 0.2;
}

export function shouldShowIcuZwiftDirectGuide(params: {
  icuConnected: boolean;
  zwiftDirectSync?: boolean | null;
  skippedStravaStubs: number;
  hasZwiftDirectRides: boolean;
  hasVirtualRides: boolean;
}): boolean {
  const { icuConnected, zwiftDirectSync, skippedStravaStubs, hasZwiftDirectRides, hasVirtualRides } = params;
  if (!icuConnected) return false;
  if (zwiftDirectSync === true || hasZwiftDirectRides) return false;
  return skippedStravaStubs > 0 || (zwiftDirectSync === false && hasVirtualRides);
}

interface IcuZwiftDirectGuideCardProps {
  userId: string;
  zwiftDirectSync?: boolean | null;
  skippedStravaStubs: number;
  syncingIcu?: boolean;
  onSyncIcu?: () => void;
}

function getZwiftGuideDismissKey(userId: string): string {
  return `chub_icu_zwift_guide_dismissed_${userId}`;
}

export function IcuZwiftDirectGuideCard({
  userId,
  zwiftDirectSync,
  skippedStravaStubs,
  syncingIcu = false,
  onSyncIcu,
}: IcuZwiftDirectGuideCardProps) {
  const { isEn, pick } = useI18n();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(getZwiftGuideDismissKey(userId)) === '1';
    } catch {
      return false;
    }
  });
  const trackedRef = useRef(false);

  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(getZwiftGuideDismissKey(userId)) === '1');
    } catch {
      setDismissed(false);
    }
  }, [userId]);

  useEffect(() => {
    if (dismissed || trackedRef.current) return;
    trackedRef.current = true;
    analytics.track('icu_zwift_guide_view', {
      zwiftDirectSync: zwiftDirectSync ?? 'unknown',
      skippedStravaStubs,
    });
  }, [dismissed, zwiftDirectSync, skippedStravaStubs]);

  if (dismissed) return null;

  const handleDismiss = () => {
    try {
      localStorage.setItem(getZwiftGuideDismissKey(userId), '1');
    } catch {
      // ignore storage errors
    }
    setDismissed(true);
    analytics.track('icu_zwift_guide_click', { action: 'dismiss' });
  };

  return (
    <section className="bg-white rounded-[20px] p-5 sm:p-6 space-y-4 text-left">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
            <h3 className="text-sm font-semibold text-[#18181B]">
              {pick(
                '只丢 Zwift 骑行？1 分钟在 Intervals.icu 开启官方直连',
                'Missing Zwift rides? Enable direct Intervals.icu sync in 1 minute'
              )}
            </h3>
            {zwiftDirectSync === false && (
              <span className="text-[11px] font-medium text-[#D94E1F] bg-[#FAF6F2] px-2 py-0.5 rounded-full">
                {pick('检测到 ICU 尚未开启 Zwift 直连', 'Zwift direct sync not enabled on ICU')}
              </span>
            )}
          </div>
          <p className="text-xs text-[#71717A] leading-relaxed">
            {pick(
              'Garmin 不转发第三方 Zwift 活动、Strava 通道又受协议限制；直接绑定 Intervals.icu 官方 Zwift 双向直连即可彻底绕开，骑完 0 手工操作自动回传。',
              'Because Strava-relayed stubs exclude power streams via Intervals.icu, connecting Zwift directly to Intervals.icu (or via Zwift → Garmin Connect → Intervals.icu) ensures zero-manual-work auto sync for every indoor ride.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={pick('关闭 Zwift 直连指引', 'Dismiss Zwift sync guide')}
          className="text-[#A1A1AA] hover:text-[#18181B] text-base leading-none px-1 shrink-0"
        >
          ×
        </button>
      </div>

      <ol className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs text-[#52525B]">
        <li className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 leading-relaxed">
          <span className="font-semibold text-[#18181B] mr-1">1.</span>
          {isEn ? (
            <>
              Open <strong className="text-[#18181B]">Intervals.icu → Settings → Zwift</strong> and click Connect
            </>
          ) : (
            <>
              打开 <strong className="text-[#18181B]">Intervals.icu → Settings → Zwift</strong> 点 Connect 授权
            </>
          )}
        </li>
        <li className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 leading-relaxed">
          <span className="font-semibold text-[#18181B] mr-1">2.</span>
          {isEn ? (
            <>
              Enable <strong className="text-[#18181B]">Download activities</strong> for automatic future sync (if <strong className="text-[#18181B]">Download Old Data</strong> errors, backfill past rides via local Zwift files or a Strava .ZIP archive)
            </>
          ) : (
            <>
              勾选 <strong className="text-[#18181B]">Download activities</strong> 开启今后自动同步（若点 <strong className="text-[#18181B]">Download Old Data</strong> 报错，补历史请走本地文件夹或 Strava .ZIP）
            </>
          )}
        </li>
        <li className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 leading-relaxed">
          <span className="font-semibold text-[#18181B] mr-1">3.</span>
          {isEn ? (
            <>
              Check <strong className="text-[#18181B]">Upload planned workouts</strong> so CyclingHub sessions sync straight into Zwift
            </>
          ) : (
            <>
              顺手勾选 <strong className="text-[#18181B]">Upload planned workouts</strong>，CyclingHub 课表自动同步进 Zwift
            </>
          )}
        </li>
      </ol>

      <div className="flex items-center gap-2.5 flex-wrap">
        <a
          href="https://intervals.icu/settings"
          target="_blank"
          rel="noreferrer"
          onClick={() => analytics.track('icu_zwift_guide_click', { action: 'open_icu_settings' })}
          className="btn-primary px-4 py-2 rounded-[10px] text-xs font-medium inline-flex items-center gap-1"
        >
          {pick('前往 Intervals.icu 开启 Zwift 直连 ↗', 'Open Intervals.icu Settings ↗')}
        </a>
        {onSyncIcu && (
          <button
            type="button"
            disabled={syncingIcu}
            onClick={() => {
              analytics.track('icu_zwift_guide_click', { action: 'resync_icu' });
              onSyncIcu();
            }}
            className="btn-surface px-3.5 py-2 rounded-[10px] text-xs font-medium disabled:opacity-50"
          >
            {syncingIcu ? pick('同步中…', 'Syncing…') : pick('已开启，立即同步', 'Done, Sync Now')}
          </button>
        )}
      </div>
    </section>
  );
}

interface StravaStubPartialNoticeBarProps {
  userId: string;
  validRides: number;
  skippedStravaStubs: number;
  surface: 'dashboard' | 'connections';
  onUploadFit: () => void;
  onOpenRescue?: () => void;
}

function getPartialDismissKey(userId: string): string {
  return `chub_strava_stub_partial_dismissed_${userId}`;
}

export function StravaStubPartialNoticeBar({
  userId,
  validRides,
  skippedStravaStubs,
  surface,
  onUploadFit,
  onOpenRescue,
}: StravaStubPartialNoticeBarProps) {
  const { isEn, pick } = useI18n();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(getPartialDismissKey(userId)) === '1';
    } catch {
      return false;
    }
  });
  const trackedRef = useRef(false);

  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(getPartialDismissKey(userId)) === '1');
    } catch {
      setDismissed(false);
    }
  }, [userId]);

  const skipRatioPct = Math.round((skippedStravaStubs / Math.max(1, validRides + skippedStravaStubs)) * 100);

  useEffect(() => {
    if (dismissed || trackedRef.current || validRides <= 0 || skippedStravaStubs <= 0) return;
    trackedRef.current = true;
    analytics.track('strava_stub_partial_notice_view', {
      surface,
      validRides,
      skippedStravaStubs,
      skipRatioPct,
    });
  }, [dismissed, validRides, skippedStravaStubs, skipRatioPct, surface]);

  if (dismissed) return null;

  const handleDismiss = () => {
    try {
      localStorage.setItem(getPartialDismissKey(userId), '1');
    } catch {
      // ignore storage errors
    }
    setDismissed(true);
    analytics.track('strava_stub_partial_notice_click', {
      surface,
      action: 'dismiss',
      validRides,
      skippedStravaStubs,
    });
  };

  return (
    <div
      className={`${
        surface === 'dashboard' ? 'bg-[#FAF9F6] px-4' : 'bg-white px-5'
      } rounded-[14px] py-3 flex items-center justify-between gap-3 text-left flex-wrap text-xs`}
    >
      <span className="text-[#71717A] inline-flex items-center gap-2">
        <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
        {isEn ? (
          <span>
            Synced <strong className="text-[#18181B] num-tabular">{validRides}</strong> rides · Skipped{' '}
            <strong className="text-[#18181B] num-tabular">{skippedStravaStubs}</strong> Strava stubs without power
          </span>
        ) : (
          <span>
            已同步 <strong className="text-[#18181B] num-tabular">{validRides}</strong> 场 · 跳过{' '}
            <strong className="text-[#18181B] num-tabular">{skippedStravaStubs}</strong> 条无功率占位
          </span>
        )}
      </span>
      <div className="flex items-center gap-3 shrink-0">
        {onOpenRescue ? (
          <button
            type="button"
            onClick={() => {
              analytics.track('strava_stub_partial_notice_click', {
                surface,
                action: 'open_rescue',
                validRides,
                skippedStravaStubs,
              });
              onOpenRescue();
            }}
            className="text-xs font-medium text-[#D94E1F] hover:text-[#C24116] transition-colors"
          >
            {pick('补回历史', 'Backfill History')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            analytics.track('strava_stub_partial_notice_click', {
              surface,
              action: 'upload_fit',
              validRides,
              skippedStravaStubs,
            });
            onUploadFit();
          }}
          className="text-xs font-medium text-[#18181B] hover:text-[#D94E1F] transition-colors"
        >
          {pick('导入 .FIT', 'Import .FIT')}
        </button>
        <a
          href="https://intervals.icu/settings"
          target="_blank"
          rel="noreferrer"
          onClick={() =>
            analytics.track('strava_stub_partial_notice_click', {
              surface,
              action: 'bind_icu_settings',
              validRides,
              skippedStravaStubs,
            })
          }
          className="text-xs text-[#71717A] hover:text-[#18181B]"
        >
          {pick('ICU 绑码表 / Zwift ↗', 'Link Head Unit / Zwift ↗')}
        </a>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={pick('关闭提示', 'Dismiss notice')}
          className="text-[#A1A1AA] hover:text-[#18181B] text-sm leading-none px-1"
        >
          ×
        </button>
      </div>
    </div>
  );
}

export type MobileStubGuideEcosystem = 'garmin' | 'zwift' | 'wahoo_domestic';

interface MobileStubGuideTabDef {
  id: MobileStubGuideEcosystem;
  labelZh: string;
  labelEn: string;
  stepsZh: string[];
  stepsEn: string[];
  showUploadPrimary?: boolean;
}

const MOBILE_STUB_GUIDE_TABS: MobileStubGuideTabDef[] = [
  {
    id: 'garmin',
    labelZh: 'Garmin 佳明',
    labelEn: 'Garmin',
    stepsZh: [
      'intervals.icu → Settings → Garmin → 勾选 Activities',
      '勾选 Download old data（回溯历史骑行）',
    ],
    stepsEn: [
      'intervals.icu → Settings → Garmin → Activities',
      'Check Download old data (backfill history)',
    ],
  },
  {
    id: 'zwift',
    labelZh: 'Zwift',
    labelEn: 'Zwift',
    stepsZh: [
      'intervals.icu → Settings → Zwift → Connect',
      '勾选 Download activities / Upload planned workouts',
    ],
    stepsEn: [
      'intervals.icu → Settings → Zwift → Connect',
      'Check Download activities / Upload planned workouts',
    ],
  },
  {
    id: 'wahoo_domestic',
    labelZh: 'Wahoo & 迈金/行者',
    labelEn: 'Wahoo & Domestic',
    stepsZh: [
      'Wahoo / COROS：intervals.icu → Settings → 对应品牌授权',
      '迈金 / 捷安特 / 行者 / 顽鹿：App 单场骑行 → 导出 .FIT → 上传 .FIT',
    ],
    stepsEn: [
      'Wahoo / COROS: intervals.icu → Settings → Connect',
      'Magene / Giant / Xingzhe / Onelap: Ride → Export .FIT → Upload',
    ],
    showUploadPrimary: true,
  },
];

interface MobileStubRescueTabsProps {
  surface: 'dashboard' | 'connections' | 'radar' | 'sync_faq';
  compact?: boolean;
  syncing?: boolean;
  onResync?: () => void;
  onOpenSettings?: (ecosystem: MobileStubGuideEcosystem) => void;
  onUploadFit?: () => void;
  uploadLabel?: string;
}

export function MobileStubRescueTabs({
  surface,
  compact = false,
  syncing = false,
  onResync,
  onOpenSettings,
  onUploadFit,
  uploadLabel,
}: MobileStubRescueTabsProps) {
  const { isEn, pick } = useI18n();
  const [ecosystem, setEcosystem] = useState<MobileStubGuideEcosystem>('garmin');
  const activeTab =
    MOBILE_STUB_GUIDE_TABS.find((t) => t.id === ecosystem) || MOBILE_STUB_GUIDE_TABS[0];

  const selectTab = (next: MobileStubGuideEcosystem) => {
    if (next === ecosystem) return;
    setEcosystem(next);
    analytics.track('strava_stub_mobile_guide_tab', {
      ecosystem: next,
      surface,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const idx = MOBILE_STUB_GUIDE_TABS.findIndex((t) => t.id === ecosystem);
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const next =
      MOBILE_STUB_GUIDE_TABS[(idx + delta + MOBILE_STUB_GUIDE_TABS.length) % MOBILE_STUB_GUIDE_TABS.length];
    selectTab(next.id);
    const nextBtn = e.currentTarget.querySelector<HTMLButtonElement>(
      `[data-stub-tab="${next.id}"]`
    );
    nextBtn?.focus();
  };

  const steps = isEn ? activeTab.stepsEn : activeTab.stepsZh;
  const uploadText = uploadLabel || pick('上传 .FIT', 'Upload .FIT');

  return (
    <div className="space-y-2.5 text-left">
      <div
        role="tablist"
        aria-label={pick('数据源直连方式', 'Direct sync sources')}
        onKeyDown={handleKeyDown}
        className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5"
      >
        {MOBILE_STUB_GUIDE_TABS.map((tab) => {
          const selected = tab.id === ecosystem;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              data-stub-tab={tab.id}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectTab(tab.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                selected
                  ? 'bg-[#18181B] text-white'
                  : 'bg-[#F5F5F2] text-[#52525B] hover:bg-[#ECECE7] hover:text-[#18181B]'
              }`}
            >
              {isEn ? tab.labelEn : tab.labelZh}
            </button>
          );
        })}
      </div>

      <ol
        role="tabpanel"
        className={`rounded-xl bg-[#F7F7F5] px-3.5 ${compact ? 'py-2.5' : 'py-3'} space-y-1.5 text-xs text-[#3F3F46] leading-relaxed`}
      >
        {steps.map((step, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className="font-semibold text-[#18181B] num-tabular shrink-0">{i + 1}.</span>
            <span className="min-w-0 break-words">{step}</span>
          </li>
        ))}
      </ol>

      <div className="flex items-center gap-2 flex-wrap">
        {activeTab.showUploadPrimary && onUploadFit ? (
          <>
            <button
              type="button"
              onClick={onUploadFit}
              className="btn-primary px-3.5 py-2 rounded-[10px] text-xs font-medium"
            >
              {uploadText}
            </button>
            <a
              href="https://intervals.icu/?settings"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                analytics.track('strava_stub_open_icu_settings', { surface, ecosystem });
                onOpenSettings?.(ecosystem);
              }}
              className="btn-surface px-3.5 py-2 rounded-[10px] text-xs font-medium inline-flex items-center gap-1"
            >
              {pick('intervals.icu 设置 ↗', 'intervals.icu Settings ↗')}
            </a>
          </>
        ) : (
          <>
            <a
              href="https://intervals.icu/?settings"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                analytics.track('strava_stub_open_icu_settings', { surface, ecosystem });
                onOpenSettings?.(ecosystem);
              }}
              className="btn-primary px-3.5 py-2 rounded-[10px] text-xs font-medium inline-flex items-center gap-1"
            >
              {pick('intervals.icu 设置 ↗', 'intervals.icu Settings ↗')}
            </a>
            {onUploadFit && (
              <button
                type="button"
                onClick={onUploadFit}
                className="btn-surface px-3.5 py-2 rounded-[10px] text-xs font-medium"
              >
                {uploadText}
              </button>
            )}
          </>
        )}
        {onResync && (
          <button
            type="button"
            disabled={syncing}
            onClick={onResync}
            className="btn-surface px-3.5 py-2 rounded-[10px] text-xs font-medium disabled:opacity-50"
          >
            {syncing ? pick('同步中…', 'Syncing…') : pick('重新同步校验', 'Re-sync')}
          </button>
        )}
      </div>
    </div>
  );
}

export interface StravaStubResolutionPathsProps {
  surface: 'dashboard' | 'connections' | 'radar' | 'sync_faq';
  skippedStravaStubs?: number;
  compact?: boolean;
  syncing?: boolean;
  onResync?: () => void;
  onOpenSettings?: () => void;
  onUploadFit?: () => void;
}

export function StravaStubResolutionPaths({
  surface,
  skippedStravaStubs = 0,
  compact = false,
  syncing = false,
  onResync,
  onOpenSettings,
  onUploadFit,
}: StravaStubResolutionPathsProps) {
  const { isEn, pick } = useI18n();

  return (
    <div className="space-y-3 text-left">
      <div className={`grid grid-cols-1 ${compact ? 'sm:grid-cols-2 gap-2.5' : 'sm:grid-cols-2 gap-3'}`}>
        {/* Path 1: Permanent Auto-Sync */}
        <div className="rounded-2xl bg-[#F7F7F5] p-3.5 sm:p-4 space-y-2.5 flex flex-col justify-between">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-[#FAF6F2] text-[#D94E1F] shrink-0">
                {pick('推荐', 'Recommended')}
              </span>
              <span className="text-[13px] font-semibold text-[#18181B] leading-snug">
                {pick('永久全自动 · 零手动操作', 'Permanent Auto-Sync · Zero Manual Steps')}
              </span>
            </div>

            <ul className="space-y-2 text-xs text-[#3F3F46] leading-relaxed">
              <li className="space-y-1">
                <div>
                  <strong className="text-[#18181B]">{pick('Zwift 骑友：', 'Zwift riders: ')}</strong>
                  {isEn ? (
                    <>
                      Link <strong className="text-[#18181B]">Garmin Connect</strong> in Zwift (free account, no watch needed) → connect Garmin Connect in Intervals.icu.
                    </>
                  ) : (
                    <>
                      在 Zwift 绑定 <strong className="text-[#18181B]">Garmin Connect</strong>（免费注册即可，无需买表）→ 再在 Intervals.icu 关联 Garmin Connect。
                    </>
                  )}
                </div>
                <div className="inline-flex items-center rounded-md bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#52525B] tracking-tight">
                  Zwift → Garmin → ICU → CyclingHub
                </div>
              </li>
              <li>
                <strong className="text-[#18181B]">
                  {pick('Garmin / Wahoo / COROS / 迈金等码表骑友：', 'Head-unit riders (Garmin / Wahoo / COROS / Magene): ')}
                </strong>
                {pick(
                  '在 Intervals.icu 设置直连你的码表品牌账号，绕开 Strava 中转即可同步完整 1Hz 功率流。',
                  'Link your head-unit brand directly in Intervals.icu Settings to bypass Strava and sync full 1Hz power streams.'
                )}
              </li>
            </ul>
          </div>

          <div className="flex items-center gap-2 flex-wrap pt-0.5">
            <a
              href="https://intervals.icu/settings"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                analytics.track('strava_stub_open_icu_settings', { surface, path: 'auto_sync' });
                onOpenSettings?.();
              }}
              className="bg-white hover:bg-[#ECECE7] active:scale-[0.98] text-[#18181B] ring-1 ring-[#E4E4DE] transition-colors min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1"
            >
              {pick('前往 Intervals.icu 设置 ↗', 'Open Intervals.icu Settings ↗')}
            </a>
            {onResync && (
              <button
                type="button"
                disabled={syncing}
                onClick={onResync}
                className="bg-white hover:bg-[#ECECE7] active:scale-[0.98] text-[#18181B] ring-1 ring-[#E4E4DE] transition-colors min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-medium disabled:opacity-50"
              >
                {syncing ? pick('同步中…', 'Syncing…') : pick('重新同步', 'Re-sync')}
              </button>
            )}
          </div>
        </div>

        {/* Path 2: See Results in 10 Seconds via Direct .FIT Upload */}
        <div className="rounded-2xl bg-[#FFF8F5] ring-1 ring-[#F3DFD6] p-3.5 sm:p-4 flex flex-col justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-white text-[#D94E1F] shrink-0">
                {pick('10 秒立即可用', 'Ready in 10s')}
              </span>
              <span className="text-[13px] font-semibold text-[#18181B] leading-snug">
                {pick('现在就看结果', 'See Results Right Now')}
              </span>
            </div>
            <p className="text-xs text-[#52525B] leading-relaxed">
              {pick(
                '直接解析 Garmin / Zwift / 行者 / 迈金导出的 .fit 文件（也支持整包 .zip）。',
                'Supports direct .fit exports from Garmin, Zwift, Xingzhe & Magene (plus .zip archives).'
              )}
            </p>
          </div>

          {onUploadFit && (
            <button
              type="button"
              onClick={() => {
                analytics.track('strava_stub_fit_cta_click', {
                  surface,
                  skippedStravaStubs,
                });
                onUploadFit();
              }}
              className="btn-primary w-full min-h-[44px] px-4 py-2.5 rounded-xl text-[13px] font-semibold inline-flex items-center justify-center gap-1.5"
            >
              <span>{pick('立即上传 .FIT 文件', 'Upload .FIT File Now')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Compact 1-line status note on Strava direct connect */}
      <div className="pt-2.5 border-t border-[#F2F2EE] flex items-start sm:items-center gap-2 text-[11px] text-[#71717A] leading-snug">
        <span className="w-1.5 h-1.5 rounded-full bg-[#D4D4D8] mt-1 sm:mt-0 shrink-0" />
        <span>
          {pick(
            'Strava 官方扩容审核中，获批后直连将自动解锁同步。',
            'Strava official capacity expansion is in review — direct auto-sync will unlock automatically once approved.'
          )}
        </span>
      </div>
    </div>
  );
}

export type IcuStubRescueTab = 'zwift' | 'headunit' | 'strava_zip';

export function resolveDefaultStubRescueTab(params: {
  zwiftDirectSync?: boolean | null;
  garminDirectSync?: boolean | null;
}): IcuStubRescueTab {
  if (params.zwiftDirectSync === true) return 'zwift';
  if (params.garminDirectSync === true) return 'headunit';
  return 'zwift';
}

export interface BatchUploadDispatchOptions {
  mode: 'fit_zip' | 'zwift_folder';
  surface: 'dashboard' | 'radar' | 'connections';
  trackRescueInline?: boolean;
  onProgress?: (progress: BatchFitProgress) => void;
}

export interface BatchUploadDispatchResult {
  ok: boolean;
  added: number;
  updated: number;
  duplicates: number;
  skipped: number;
  errors: number;
  total: number;
  statusMessage?: { type: 'ok' | 'err'; text: string };
}

interface IcuStubDeviceRescuePanelProps {
  skippedStravaStubs: number;
  surface: 'dashboard' | 'radar' | 'connections';
  zwiftDirectSync?: boolean | null;
  garminDirectSync?: boolean | null;
  syncing?: boolean;
  inDialog?: boolean;
  onResync?: () => void;
  onOpenSettings?: () => void;
  onFallbackUploadClick?: () => void;
  onBatchUploadFiles?: (
    files: File[],
    options?: BatchUploadDispatchOptions
  ) => Promise<BatchUploadDispatchResult>;
  onUploadCompleted?: (result: BatchUploadDispatchResult) => void;
}

const RESCUE_TABS: Array<{ id: IcuStubRescueTab; labelZh: string; labelEn: string }> = [
  { id: 'zwift', labelZh: 'Zwift / 室内台', labelEn: 'Zwift / Indoor' },
  { id: 'headunit', labelZh: '佳明 / 高驰 / Wahoo', labelEn: 'Garmin / COROS / Wahoo' },
  { id: 'strava_zip', labelZh: '纯 Strava 导出包', labelEn: 'Strava Archive (.ZIP)' },
];

function IcuStubDeviceRescuePanel({
  skippedStravaStubs,
  surface,
  zwiftDirectSync = null,
  garminDirectSync = null,
  syncing = false,
  inDialog = false,
  onResync,
  onOpenSettings,
  onFallbackUploadClick,
  onBatchUploadFiles,
  onUploadCompleted,
}: IcuStubDeviceRescuePanelProps) {
  const { isEn, pick } = useI18n();
  const baseId = useId();
  const canPickFolder = useMemo(() => supportsDirectoryPicker(), []);
  const [activeTab, setActiveTab] = useState<IcuStubRescueTab>(() =>
    resolveDefaultStubRescueTab({ zwiftDirectSync, garminDirectSync })
  );
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<BatchFitProgress | null>(null);
  const [uploadFeedback, setUploadFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const tabBtnRefs = useRef<Partial<Record<IcuStubRescueTab, HTMLButtonElement | null>>>({});

  // Sync default tab when detection flags hydrate
  useEffect(() => {
    setActiveTab(resolveDefaultStubRescueTab({ zwiftDirectSync, garminDirectSync }));
  }, [zwiftDirectSync, garminDirectSync]);

  const handleSelectTab = (next: IcuStubRescueTab) => {
    if (next === activeTab) return;
    setActiveTab(next);
    analytics.track('icu_stub_rescue_tab_switch', {
      tab: next,
      zwiftDirectSync: zwiftDirectSync ?? null,
      garminDirectSync: garminDirectSync ?? null,
    });
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = RESCUE_TABS.findIndex((t) => t.id === activeTab);
    if (idx < 0) return;
    let nextIdx = idx;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % RESCUE_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + RESCUE_TABS.length) % RESCUE_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = RESCUE_TABS.length - 1;
    else return;
    e.preventDefault();
    const nextTab = RESCUE_TABS[nextIdx].id;
    tabBtnRefs.current[nextTab]?.focus();
  };

  const dispatchInlineUpload = async (rawFiles: FileList | File[], mode: 'fit_zip' | 'zwift_folder') => {
    const fileArr = Array.from(rawFiles || []);
    if (fileArr.length === 0) return;
    if (!onBatchUploadFiles) {
      onFallbackUploadClick?.();
      return;
    }
    setUploading(true);
    setUploadFeedback(null);
    setUploadProgress(null);
    try {
      const res = await onBatchUploadFiles(fileArr, {
        mode,
        surface,
        trackRescueInline: inDialog,
        onProgress: (p) => setUploadProgress(p),
      });
      if (res.statusMessage) {
        setUploadFeedback(res.statusMessage);
      }
      onUploadCompleted?.(res);
    } catch (err: any) {
      setUploadFeedback({
        type: 'err',
        text: err?.message || pick('导入失败，请稍后重试', 'Import failed. Please try again.'),
      });
    } finally {
      setUploading(false);
    }
  };

  const progressPct =
    uploadProgress && uploadProgress.total > 0
      ? Math.min(100, Math.round((uploadProgress.done / uploadProgress.total) * 100))
      : 0;

  const renderInlineDropzone = (variant: 'zwift' | 'strava_zip') => {
    const promptText =
      variant === 'strava_zip'
        ? pick('拖入 Strava .ZIP 压缩包，或点击选择文件', 'Drop Strava .ZIP archive here, or click to select')
        : pick('或直接拖入 / 选择 .FIT / .fit.gz / .ZIP 文件', 'Or drop / select .FIT, .fit.gz, or .ZIP files');
    const acceptAttr = '.fit,.FIT,.gz,.GZ,.zip,.ZIP';

    return (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploading) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!uploading && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            void dispatchInlineUpload(e.dataTransfer.files, 'fit_zip');
          }
        }}
        className={`rounded-2xl border border-dashed transition-colors ${
          dragging
            ? 'border-[#D94E1F] bg-[#FFF8F5]'
            : 'border-[#DCDCD6] hover:border-[#D94E1F]/60 bg-[#FAF9F6]'
        }`}
      >
        <label
          className={`flex items-center justify-between gap-3 px-4 py-3.5 text-xs ${
            uploading ? 'pointer-events-none opacity-65' : 'cursor-pointer'
          }`}
        >
          <span className="text-[#52525B] font-medium truncate">
            {uploading && uploadProgress
              ? pick(
                  `正在导入 (${uploadProgress.done}/${uploadProgress.total})…`,
                  `Importing (${uploadProgress.done}/${uploadProgress.total})…`
                )
              : promptText}
          </span>
          <span className="btn-surface bg-white h-8 px-3 rounded-[9px] text-xs font-medium inline-flex items-center shrink-0">
            {uploading ? pick('解析中…', 'Parsing…') : pick('选择文件', 'Choose Files')}
          </span>
          <input
            type="file"
            multiple
            accept={acceptAttr}
            className="hidden"
            disabled={uploading}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void dispatchInlineUpload(e.target.files, 'fit_zip');
              }
              e.target.value = '';
            }}
          />
        </label>
      </div>
    );
  };

  return (
    <div className="space-y-3.5 text-left">
      {/* Direct factual diagnosis line */}
      {zwiftDirectSync === true && skippedStravaStubs >= 1 ? (
        <div className="rounded-2xl bg-[#FAF9F6] px-4 py-3 text-xs sm:text-[13px] text-[#18181B] leading-relaxed flex items-start gap-2.5">
          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 shrink-0" />
          <span className="font-medium num-tabular">
            {pick(
              `你已开启 Zwift 直连（以后新骑会自动同步），但 Zwift 不回补这 ${skippedStravaStubs} 场历史记录。`,
              `Zwift direct sync is on (future rides will auto-sync), but Zwift does not backfill these ${skippedStravaStubs} past rides.`
            )}
          </span>
        </div>
      ) : garminDirectSync === true && skippedStravaStubs >= 1 ? (
        <div className="rounded-2xl bg-[#FAF9F6] px-4 py-3 text-xs sm:text-[13px] text-[#18181B] leading-relaxed flex items-start gap-2.5">
          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 shrink-0" />
          <span className="font-medium num-tabular">
            {pick(
              `已开启 Garmin 直连，但历史 ${skippedStravaStubs} 场尚未回补；在 ICU 点 Download old data 或直接导入文件即可补齐。`,
              `Garmin direct sync is on, but ${skippedStravaStubs} past rides are not backfilled yet — click Download old data on ICU or import files below.`
            )}
          </span>
        </div>
      ) : (
        <p className="text-xs sm:text-[13px] text-[#52525B] leading-relaxed">
          {pick(
            'Strava 政策禁止 Intervals.icu 转发其来源活动，重同步仍为 0 场。按设备直接导入：',
            'Strava blocks Intervals.icu from forwarding Strava-sourced activities, so re-syncing stays at 0.'
          )}
        </p>
      )}

      {/* 3-Tab Device Router (Modern Web Guidance accessible single-row tablist) */}
      <div
        role="tablist"
        aria-label={pick('按设备选择导入方式', 'Choose import path by device')}
        onKeyDown={handleTabKeyDown}
        className="flex items-center gap-4 sm:gap-5 border-b border-[#EFEFED] overflow-x-auto no-scrollbar"
      >
        {RESCUE_TABS.map((tab) => {
          const selected = tab.id === activeTab;
          const tabId = `${baseId}-tab-${tab.id}`;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabBtnRefs.current[tab.id] = el;
              }}
              id={tabId}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => handleSelectTab(tab.id)}
              className={`relative flex-none pb-2.5 text-xs sm:text-[13px] font-medium whitespace-nowrap transition-colors ${
                selected
                  ? 'text-[#18181B] after:content-[""] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-[#D94E1F]'
                  : 'text-[#71717A] hover:text-[#18181B]'
              }`}
            >
              {isEn ? tab.labelEn : tab.labelZh}
            </button>
          );
        })}
      </div>

      {/* Active Tab Panel */}
      {activeTab === 'zwift' && (
        <div
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-zwift`}
          className="space-y-3"
        >
          {canPickFolder && (
            <div className="hidden sm:flex items-center justify-between gap-4 rounded-2xl bg-[#FAF9F6] p-4">
              <div className="min-w-0 space-y-1">
                <div className="text-[13px] font-semibold text-[#18181B]">
                  {pick('从 Zwift 本地目录一键导入全部历史', 'Import All Rides from Local Zwift Folder')}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap text-[11px] font-mono text-[#71717A]">
                  <code className="bg-white px-2 py-0.5 rounded-md text-[#18181B]">
                    {pick('文稿/Zwift/Activities', 'Documents/Zwift/Activities')}
                  </code>
                  {!isEn && <span>Documents/Zwift/Activities</span>}
                </div>
              </div>
              <label
                className={`btn-primary h-10 px-4 rounded-xl text-[13px] font-semibold shrink-0 inline-flex items-center justify-center ${
                  uploading ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                <span>
                  {uploading
                    ? pick('导入中…', 'Importing…')
                    : pick('一键选 Zwift 文件夹导入', 'Select Zwift Folder')}
                </span>
                <input
                  type="file"
                  multiple
                  {...({ webkitdirectory: '', directory: '' } as any)}
                  className="hidden"
                  disabled={uploading}
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      void dispatchInlineUpload(e.target.files, 'zwift_folder');
                    }
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          )}

          {/* Mobile note (directory picker requires desktop browser) */}
          <div className={`${canPickFolder ? 'sm:hidden' : ''} rounded-2xl bg-[#FAF9F6] p-3.5 flex items-center justify-between gap-3 text-xs text-[#52525B]`}>
            <span className="leading-relaxed">
              {pick(
                '电脑端可直接选 Documents/Zwift/Activities 目录批量导入；手机端可用 Strava .ZIP 导出包。',
                'On desktop, select Documents/Zwift/Activities directly; on mobile, import a Strava .ZIP archive.'
              )}
            </span>
            <button
              type="button"
              onClick={() => handleSelectTab('strava_zip')}
              className="text-[#D94E1F] font-semibold shrink-0"
            >
              {pick('导出 .ZIP →', '.ZIP →')}
            </button>
          </div>

          {renderInlineDropzone('zwift')}

          {zwiftDirectSync !== true && (
            <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5 text-xs text-[#71717A]">
              <span>{pick('以后新骑自动同步：', 'Auto-sync future rides:')}</span>
              <a
                href="https://intervals.icu/settings"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  analytics.track('strava_stub_open_icu_settings', { surface, path: 'zwift_tab' });
                  onOpenSettings?.();
                }}
                className="font-medium text-[#18181B] hover:text-[#D94E1F] transition-colors"
              >
                {pick('Intervals.icu Settings → Zwift ↗', 'Intervals.icu Settings → Zwift ↗')}
              </a>
            </div>
          )}
        </div>
      )}

      {activeTab === 'headunit' && (
        <div
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-headunit`}
          className="space-y-3"
        >
          <ol className="rounded-2xl bg-[#FAF9F6] p-4 space-y-2.5 text-xs sm:text-[13px] text-[#3F3F46] leading-relaxed">
            <li className="flex items-start gap-2">
              <span className="font-semibold text-[#18181B] num-tabular shrink-0">1.</span>
              <span>
                {isEn ? (
                  <>
                    Open{' '}
                    <a
                      href="https://intervals.icu/settings"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={onOpenSettings}
                      className="font-semibold text-[#18181B] underline underline-offset-2 hover:text-[#D94E1F]"
                    >
                      Intervals.icu Settings ↗
                    </a>{' '}
                    and connect Garmin / COROS / Wahoo
                    {garminDirectSync === true ? ' (Garmin already linked)' : ''}.
                  </>
                ) : (
                  <>
                    打开{' '}
                    <a
                      href="https://intervals.icu/settings"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={onOpenSettings}
                      className="font-semibold text-[#18181B] underline underline-offset-2 hover:text-[#D94E1F]"
                    >
                      Intervals.icu Settings ↗
                    </a>{' '}
                    绑定佳明 / 高驰 / Wahoo 直连
                    {garminDirectSync === true ? '（已检测到 Garmin 直连）' : ''}。
                  </>
                )}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-semibold text-[#18181B] num-tabular shrink-0">2.</span>
              <span>
                {isEn ? (
                  <>
                    Click <strong className="text-[#18181B]">Download old data</strong> inside that device connection to backfill history, then re-sync ICU below.
                  </>
                ) : (
                  <>
                    务必点开对应设备的 <strong className="text-[#18181B]">Download old data（下载旧活动）</strong> 补回历史，完成后点下方重同步。
                  </>
                )}
              </span>
            </li>
          </ol>

          <div className="flex items-center gap-2.5 flex-wrap">
            <a
              href="https://intervals.icu/settings"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                analytics.track('strava_stub_open_icu_settings', { surface, path: 'headunit_tab' });
                onOpenSettings?.();
              }}
              className="btn-primary h-10 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1"
            >
              {pick('打开 Intervals.icu Settings ↗', 'Open Intervals.icu Settings ↗')}
            </a>
            {onResync && (
              <button
                type="button"
                disabled={syncing}
                onClick={onResync}
                className="btn-surface h-10 px-4 rounded-xl text-xs font-medium disabled:opacity-50"
              >
                {syncing ? pick('同步中…', 'Syncing…') : pick('重同步 ICU', 'Re-sync ICU')}
              </button>
            )}
          </div>
        </div>
      )}

      {activeTab === 'strava_zip' && (
        <div
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-strava_zip`}
          className="space-y-3"
        >
          <div className="rounded-2xl bg-[#FAF9F6] p-4 space-y-3">
            <ol className="space-y-2 text-xs sm:text-[13px] text-[#3F3F46] leading-relaxed">
              <li className="flex items-start gap-2">
                <span className="font-semibold text-[#18181B] num-tabular shrink-0">1.</span>
                <span>
                  {isEn ? (
                    <>
                      Open Strava’s export page and click Step 2 <strong className="text-[#18181B]">Request Your Archive</strong> (does not delete your account).
                    </>
                  ) : (
                    <>
                      打开 Strava 官方数据导出页，点第 2 步 <strong className="text-[#18181B]">Request Your Archive</strong>（不会删除账号）。
                    </>
                  )}
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="font-semibold text-[#18181B] num-tabular shrink-0">2.</span>
                <span>
                  {isEn ? (
                    <>
                      Download the <code className="font-mono text-[#18181B]">.zip</code> from email in 5–15 min and drop it below <strong className="text-[#18181B]">without unzipping</strong>.
                    </>
                  ) : (
                    <>
                      5–15 分钟收邮件下载 <code className="font-mono text-[#18181B]">.zip</code>，<strong className="text-[#18181B]">不用解压</strong>，直接拖进下方上传区。
                    </>
                  )}
                </span>
              </li>
            </ol>

            <a
              href="https://www.strava.com/athlete/delete_your_account"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => analytics.track('strava_archive_guide_open', { source: 'icu_stub_rescue_tab' })}
              className="btn-primary h-9 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1"
            >
              {pick('前往 Strava 官方数据导出页 ↗', 'Open Strava Export Page ↗')}
            </a>
          </div>

          {renderInlineDropzone('strava_zip')}
        </div>
      )}

      {/* Live Inline Batch Upload Progress Bar */}
      {uploadProgress && uploadProgress.total > 0 && (
        <div className="rounded-2xl bg-[#F7F7F5] p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="inline-flex items-center gap-2 font-semibold text-[#18181B] num-tabular">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  uploadProgress.running ? 'bg-[#D94E1F] animate-pulse' : 'bg-[#22C55E]'
                }`}
              />
              {uploadProgress.running
                ? pick(
                    `解析入库中 (${uploadProgress.done}/${uploadProgress.total})…`,
                    `Importing (${uploadProgress.done}/${uploadProgress.total})…`
                  )
                : pick(
                    `导入完成 (${uploadProgress.total} 个文件)`,
                    `Import complete (${uploadProgress.total} files)`
                  )}
            </span>
            <span className="text-[11px] text-[#71717A] num-tabular">
              {pick('新增', 'Added')} <strong className="text-[#18181B]">{uploadProgress.added}</strong>
              {uploadProgress.duplicates > 0 ? (
                <>
                  {' '}· {pick('去重', 'Dupes')} <strong className="text-[#18181B]">{uploadProgress.duplicates}</strong>
                </>
              ) : null}
              {uploadProgress.skipped > 0 ? (
                <>
                  {' '}· {pick('过滤', 'Skipped')} <strong className="text-[#71717A]">{uploadProgress.skipped}</strong>
                </>
              ) : null}
              {uploadProgress.errors > 0 ? (
                <>
                  {' '}· {pick('失败', 'Errors')} <strong className="text-[#D94E1F]">{uploadProgress.errors}</strong>
                </>
              ) : null}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#E7E7E2] overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                uploadProgress.running ? 'bg-[#D94E1F]' : 'bg-[#22C55E]'
              }`}
              style={{ width: `${Math.max(4, progressPct)}%` }}
            />
          </div>
          {uploadProgress.zipExtractedInfo && (
            <div className="text-[11px] text-[#71717A]">{uploadProgress.zipExtractedInfo}</div>
          )}
        </div>
      )}

      {uploadFeedback && (
        <div
          className={`px-3.5 py-2.5 rounded-xl text-xs leading-relaxed ${
            uploadFeedback.type === 'ok'
              ? 'bg-[#EEFDF3] text-[#15803D]'
              : 'bg-[#FEF2F0] text-[#B42318]'
          }`}
        >
          {uploadFeedback.text}
        </div>
      )}
    </div>
  );
}

interface StravaStubNoticeCardProps {
  skippedStravaStubs: number;
  surface: 'dashboard' | 'connections';
  embedded?: boolean;
  zwiftDirectSync?: boolean | null;
  garminDirectSync?: boolean | null;
  syncing?: boolean;
  onResync?: () => void;
  onGoConnections?: () => void;
  onTriggerUpload?: () => void;
  onBatchUploadFiles?: (
    files: File[],
    options?: BatchUploadDispatchOptions
  ) => Promise<BatchUploadDispatchResult>;
  onConnectStrava?: () => void;
}

export function StravaStubNoticeCard({
  skippedStravaStubs,
  surface,
  embedded = false,
  zwiftDirectSync = null,
  garminDirectSync = null,
  syncing = false,
  onResync,
  onGoConnections,
  onTriggerUpload,
  onBatchUploadFiles,
  onConnectStrava,
}: StravaStubNoticeCardProps) {
  const { pick } = useI18n();
  const trackedRef = useRef(false);

  useEffect(() => {
    if (trackedRef.current) return;
    trackedRef.current = true;
    analytics.track('sync_zero_rides_strava_stubs', {
      skippedStravaStubs,
      surface,
    });
  }, [skippedStravaStubs, surface]);

  const handleUpload = onTriggerUpload ?? onGoConnections;

  return (
    <div
      className={
        embedded
          ? 'space-y-3.5 text-left'
          : 'bg-white rounded-[20px] p-5 sm:p-6 space-y-3.5 text-left'
      }
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <h3 className="text-sm sm:text-[15px] font-semibold text-[#18181B] num-tabular flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
          <span>
            {skippedStravaStubs > 0
              ? pick(
                  `${skippedStravaStubs} 条 Strava 空占位 · 0 场有效骑行`,
                  `${skippedStravaStubs} Strava ${skippedStravaStubs === 1 ? 'stub' : 'stubs'} · 0 valid rides`
                )
              : pick(
                  '已连接 Intervals.icu · 当前 0 场骑行记录',
                  'Intervals.icu connected · 0 rides synced'
                )}
          </span>
        </h3>
        {onConnectStrava && (
          <button
            type="button"
            onClick={onConnectStrava}
            className="text-xs font-medium text-[#71717A] hover:text-[#18181B] shrink-0"
          >
            {pick('直连 Strava', 'Connect Strava')}
          </button>
        )}
      </div>

      <IcuStubDeviceRescuePanel
        skippedStravaStubs={skippedStravaStubs}
        surface={surface}
        zwiftDirectSync={zwiftDirectSync}
        garminDirectSync={garminDirectSync}
        syncing={syncing}
        onResync={onResync}
        onFallbackUploadClick={handleUpload}
        onBatchUploadFiles={onBatchUploadFiles}
      />
    </div>
  );
}

interface IcuStubRescueDialogProps {
  open: boolean;
  skippedStravaStubs: number;
  validRides?: number;
  surface: 'dashboard' | 'radar' | 'connections';
  zwiftDirectSync?: boolean | null;
  garminDirectSync?: boolean | null;
  syncing?: boolean;
  onResync?: () => void;
  onUploadFitZip?: () => void;
  onBatchUploadFiles?: (
    files: File[],
    options?: BatchUploadDispatchOptions
  ) => Promise<BatchUploadDispatchResult>;
  onClose: () => void;
}

export function IcuStubRescueDialog({
  open,
  skippedStravaStubs,
  validRides = 0,
  surface,
  zwiftDirectSync = null,
  garminDirectSync = null,
  syncing = false,
  onResync,
  onUploadFitZip,
  onBatchUploadFiles,
  onClose,
}: IcuStubRescueDialogProps) {
  const { pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const actionTakenRef = useRef(false);
  const autoCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      actionTakenRef.current = false;
      if (!isDialogOpenCompat(dialog)) {
        safeShowModal(dialog);
        analytics.track('icu_stub_resync_rescue_open', {
          surface,
          skippedStravaStubs,
          zwiftDirectSync: zwiftDirectSync ?? null,
          garminDirectSync: garminDirectSync ?? null,
        });
      }
    } else {
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current);
        autoCloseTimerRef.current = null;
      }
      safeCloseDialog(dialog);
    }
  }, [open, surface, skippedStravaStubs, zwiftDirectSync, garminDirectSync]);

  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current) clearTimeout(autoCloseTimerRef.current);
    };
  }, []);

  const handleDismiss = useCallback(() => {
    if (autoCloseTimerRef.current) {
      clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
    if (!actionTakenRef.current) {
      actionTakenRef.current = true;
      analytics.track('icu_stub_resync_rescue_action', {
        action: 'dismiss',
        surface,
        skippedStravaStubs,
      });
    }
    safeCloseDialog(dialogRef.current);
    onClose();
  }, [onClose, surface, skippedStravaStubs]);

  useDialogLightDismissFallback(dialogRef, handleDismiss);
  useDialogCompatOutsideDismiss(dialogRef, open, handleDismiss);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as any)}
      aria-labelledby="icu-stub-rescue-title"
      onCancel={(e) => {
        e.preventDefault();
        handleDismiss();
      }}
      onClose={() => {
        if (open) handleDismiss();
      }}
      className="m-auto w-[min(94vw,40rem)] max-h-[calc(100dvh-24px)] overflow-y-auto overscroll-contain rounded-[22px] border-0 bg-white p-0 text-[#18181B] shadow-2xl"
    >
      <div className="px-5 sm:px-6 pt-5 pb-3 flex items-start justify-between gap-3">
        <h1
          id="icu-stub-rescue-title"
          className="text-base font-semibold text-[#18181B] leading-snug num-tabular flex items-center gap-2"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
          <span>
            {validRides > 0
              ? pick(
                  `已同步 ${validRides} 场 · ${skippedStravaStubs} 条 Strava 空占位`,
                  `${validRides} synced · ${skippedStravaStubs} Strava stubs`
                )
              : pick(
                  `${skippedStravaStubs} 条 Strava 空占位 · 0 场有效骑行`,
                  `${skippedStravaStubs} Strava ${skippedStravaStubs === 1 ? 'stub' : 'stubs'} · 0 valid rides`
                )}
          </span>
        </h1>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={pick('关闭', 'Close')}
          className="w-10 h-10 -mr-2 -mt-2 rounded-xl flex items-center justify-center text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] text-lg shrink-0"
        >
          ×
        </button>
      </div>

      <div className="px-5 sm:px-6 pb-6">
        <IcuStubDeviceRescuePanel
          skippedStravaStubs={skippedStravaStubs}
          surface={surface}
          zwiftDirectSync={zwiftDirectSync}
          garminDirectSync={garminDirectSync}
          syncing={syncing}
          inDialog
          onResync={
            onResync
              ? () => {
                  actionTakenRef.current = true;
                  analytics.track('icu_stub_resync_rescue_action', {
                    action: 'resync_icu',
                    surface,
                    skippedStravaStubs,
                  });
                  onResync();
                }
              : undefined
          }
          onOpenSettings={() => {
            actionTakenRef.current = true;
            analytics.track('icu_stub_resync_rescue_action', {
              action: 'open_icu_settings',
              surface,
              skippedStravaStubs,
            });
          }}
          onFallbackUploadClick={
            onUploadFitZip
              ? () => {
                  actionTakenRef.current = true;
                  analytics.track('icu_stub_resync_rescue_action', {
                    action: 'upload_fit_zip',
                    surface,
                    skippedStravaStubs,
                  });
                  safeCloseDialog(dialogRef.current);
                  onClose();
                  onUploadFitZip();
                }
              : undefined
          }
          onBatchUploadFiles={onBatchUploadFiles}
          onUploadCompleted={(res) => {
            actionTakenRef.current = true;
            if (res.added + res.updated > 0) {
              analytics.track('icu_stub_resync_rescue_action', {
                action: 'inline_upload_success',
                surface,
                skippedStravaStubs,
                added: res.added,
              });
              autoCloseTimerRef.current = setTimeout(() => {
                safeCloseDialog(dialogRef.current);
                onClose();
              }, 900);
            }
          }}
        />
      </div>
    </dialog>
  );
}

interface IcuStubDisconnectDialogProps {
  open: boolean;
  skippedStravaStubs: number;
  ftp: number;
  weightKg: number;
  onUploadInstead: () => void;
  onConfirmDisconnect: () => void;
  onClose: () => void;
}

export function IcuStubDisconnectDialog({
  open,
  skippedStravaStubs,
  ftp,
  weightKg,
  onUploadInstead,
  onConfirmDisconnect,
  onClose,
}: IcuStubDisconnectDialogProps) {
  const { pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) safeShowModal(dialog);
    else safeCloseDialog(dialog);
  }, [open]);

  const handleClose = useCallback(() => {
    safeCloseDialog(dialogRef.current);
    onClose();
  }, [onClose]);

  useDialogLightDismissFallback(dialogRef, handleClose);
  useDialogCompatOutsideDismiss(dialogRef, open, handleClose);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as any)}
      aria-labelledby="icu-stub-disconnect-title"
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
      onClose={() => {
        if (open) handleClose();
      }}
      className="m-auto w-[min(92vw,29rem)] rounded-[22px] border-0 bg-white p-0 text-[#18181B] shadow-2xl"
    >
      <div className="px-6 pt-5 pb-3 flex items-start justify-between gap-3">
        <h1
          id="icu-stub-disconnect-title"
          className="text-base font-semibold text-[#18181B] leading-snug"
        >
          {pick('无需断开 Intervals.icu', 'Keep Intervals.icu connected?')}
        </h1>
        <button
          type="button"
          onClick={handleClose}
          aria-label={pick('关闭', 'Close')}
          className="w-8 h-8 -mr-2 -mt-1 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] shrink-0"
        >
          ×
        </button>
      </div>

      <div className="px-6 pb-5 space-y-4">
        <p className="text-[13px] text-[#52525B] leading-relaxed num-tabular">
          {pick(
            `已从 Intervals.icu 同步体能参数（${ftp}W · ${weightKg}kg）。当前 0 场有效骑行是因 ${skippedStravaStubs} 条 Strava 占位不含功率，无需断开连接，直接上传 .FIT / .ZIP 或去 ICU 绑定码表即可补齐历史骑行。`,
            `Your fitness metrics (${ftp}W · ${weightKg} kg) are already synced from Intervals.icu. The 0 valid rides are caused by ${skippedStravaStubs} power-less Strava stubs — no need to disconnect. Upload .FIT / .ZIP files or link your head unit in Intervals.icu to backfill history.`
          )}
        </p>

        <div className="flex flex-col sm:flex-row-reverse items-stretch sm:items-center gap-2 pt-1">
          <button
            type="button"
            autoFocus
            onClick={() => {
              analytics.track('icu_stub_disconnect_intercept', {
                action: 'upload_instead',
                skippedStravaStubs,
              });
              safeCloseDialog(dialogRef.current);
              onClose();
              onUploadInstead();
            }}
            className="btn-primary flex-1 h-10 px-4 rounded-[11px] text-[13px] font-medium"
          >
            {pick('去上传 .FIT / .ZIP', 'Upload .FIT / .ZIP')}
          </button>
          <button
            type="button"
            onClick={() => {
              analytics.track('icu_stub_disconnect_intercept', {
                action: 'confirm_disconnect',
                skippedStravaStubs,
              });
              safeCloseDialog(dialogRef.current);
              onClose();
              onConfirmDisconnect();
            }}
            className="btn-surface h-10 px-4 rounded-[11px] text-[13px] font-medium text-[#71717A] hover:text-[#18181B]"
          >
            {pick('仍要断开', 'Disconnect Anyway')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
