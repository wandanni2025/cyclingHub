import { useEffect, useRef, useState } from 'react';
import { analytics } from '../services/analytics';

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

interface StravaStubPartialNoticeBarProps {
  userId: string;
  validRides: number;
  skippedStravaStubs: number;
  surface: 'dashboard' | 'connections';
  onUploadFit: () => void;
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
}: StravaStubPartialNoticeBarProps) {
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
      // ignore storage errors in private mode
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
    <div className="bg-[#FFF9F7] border border-[#F5C2B3] rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-left flex-wrap">
      <span className="text-[11px] text-[#5E626B]">
        已同步 <strong className="text-[#111214] num-tabular">{validRides}</strong> 场 · 跳过{' '}
        <strong className="text-[#111214] num-tabular">{skippedStravaStubs}</strong> 条 Strava 无功率占位
      </span>
      <div className="flex items-center gap-2 shrink-0">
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
          className="px-2 py-0.5 rounded-md bg-[#111214] hover:bg-[#2A2C30] text-white text-[11px] font-medium transition-colors"
        >
          导入 .FIT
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
          className="text-[11px] text-[#D94E1F] font-medium underline underline-offset-2"
        >
          ICU 直连码表
        </a>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="关闭提示"
          className="text-[#8C9099] hover:text-[#111214] text-sm leading-none px-1"
        >
          ×
        </button>
      </div>
    </div>
  );
}

interface StravaStubNoticeCardProps {
  skippedStravaStubs: number;
  surface: 'dashboard' | 'connections';
  onGoConnections?: () => void;
  onTriggerUpload?: () => void;
  onConnectStrava?: () => void;
}

export function StravaStubNoticeCard({
  skippedStravaStubs,
  surface,
  onGoConnections,
  onTriggerUpload,
  onConnectStrava,
}: StravaStubNoticeCardProps) {
  const trackedRef = useRef(false);

  useEffect(() => {
    if (trackedRef.current || skippedStravaStubs <= 0) return;
    trackedRef.current = true;
    analytics.track('sync_zero_rides_strava_stubs', {
      skippedStravaStubs,
      surface,
    });
  }, [skippedStravaStubs, surface]);

  return (
    <div className="bg-[#FFF9F7] border border-[#F5C2B3] rounded-2xl p-4 space-y-3 text-left">
      <div className="space-y-1">
        <h3 className="text-sm font-bold text-[#111214]">
          检测到 {skippedStravaStubs} 条 Strava 空占位记录
        </h3>
        <p className="text-xs text-[#5E626B] leading-relaxed">
          因 Strava 协议限制，Intervals.icu 内的 Strava 记录不含功率与时长。请上传码表原始 `.fit`，或在 Intervals.icu 绑定 Garmin / 高驰 / Wahoo / Zwift 直连。
        </p>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {surface === 'dashboard' && onGoConnections && (
          <button
            type="button"
            onClick={onGoConnections}
            className="px-3.5 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
          >
            导入 .FIT 原文件 →
          </button>
        )}
        {surface === 'connections' && onTriggerUpload && (
          <button
            type="button"
            onClick={onTriggerUpload}
            className="px-3.5 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
          >
            选择 .FIT 文件上传
          </button>
        )}
        <a
          href="https://intervals.icu/settings"
          target="_blank"
          rel="noreferrer"
          className="px-3.5 py-2 rounded-xl bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium transition-colors"
        >
          Intervals.icu 绑码表 ↗
        </a>
        {onConnectStrava && (
          <button
            type="button"
            onClick={onConnectStrava}
            className="px-3 py-2 rounded-xl bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#5E626B] text-xs transition-colors"
          >
            直连 Strava
          </button>
        )}
      </div>
    </div>
  );
}
