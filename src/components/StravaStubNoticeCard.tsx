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
    <div className="bg-[#FFF9F7] border border-[#F5C2B3] rounded-xl px-4 py-3 flex items-start gap-2.5 text-left">
      <span className="mt-0.5 w-4 h-4 rounded-full bg-[#D94E1F]/12 text-[#D94E1F] text-[10px] font-bold flex items-center justify-center shrink-0">
        !
      </span>
      <div className="flex-1 min-w-0 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <p className="text-xs text-[#5E626B] leading-relaxed">
            已同步 <span className="font-semibold text-[#111214] num-tabular">{validRides}</span> 场有效骑行，另有{' '}
            <span className="font-semibold text-[#111214] num-tabular">{skippedStravaStubs}</span> 条来自 Strava 的活动因 Strava API 协议限制仅返回空占位而被跳过。
          </p>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="关闭提示"
            title="不再提示"
            className="text-[#8C9099] hover:text-[#111214] text-sm leading-none px-1 -mr-1 shrink-0 transition-colors"
          >
            ×
          </button>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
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
            className="px-2.5 py-1 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-[11px] font-medium transition-colors"
          >
            上传 .fit 补全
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
            className="text-[11px] text-[#D94E1F] hover:text-[#BF4117] font-medium underline underline-offset-2 transition-colors"
          >
            在 Intervals.icu 绑定 Garmin / 高驰 / Wahoo / Zwift 直连 →
          </a>
        </div>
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
    <div className="bg-[#FFF9F7] border border-[#F5C2B3] rounded-2xl p-5 space-y-3.5 text-left">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 w-5 h-5 rounded-full bg-[#D94E1F]/12 text-[#D94E1F] text-xs font-bold flex items-center justify-center shrink-0">
          !
        </span>
        <div className="space-y-1 min-w-0">
          <h3 className="text-sm font-bold text-[#111214]">
            为什么同步成功却是 0 场骑行？检测到 {skippedStravaStubs} 条 Strava 占位记录
          </h3>
          <p className="text-xs text-[#5E626B] leading-relaxed">
            你的 Intervals.icu 已连接成功，但其中这 {skippedStravaStubs} 条活动来自 Strava。受 Strava API 协议限制，第三方平台通过 Intervals.icu 仅能读取到空占位记录（不含时长、距离与功率流），无法直接导入分析。
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <div className="p-3 rounded-xl bg-white border border-[#E5E4DF] space-y-1">
          <div className="font-semibold text-[#111214]">方案 1 · 上传 .FIT（推荐）</div>
          <p className="text-[11px] text-[#5E626B] leading-snug">
            导出 Garmin / 高驰 / 迈金 / iGPSPORT 原文件上传，秒级解析功率流并计入全国对比基准。
          </p>
        </div>
        <div className="p-3 rounded-xl bg-white border border-[#E5E4DF] space-y-1">
          <div className="font-semibold text-[#111214]">方案 2 · 码表直连 ICU</div>
          <p className="text-[11px] text-[#5E626B] leading-snug">
            在{' '}
            <a
              href="https://intervals.icu/settings"
              target="_blank"
              rel="noreferrer"
              className="text-[#D94E1F] font-medium underline underline-offset-2"
            >
              Intervals.icu 设置
            </a>{' '}
            绑定 Garmin / COROS / Wahoo / Zwift，即可自动同步完整功率数据。
          </p>
        </div>
        <div className="p-3 rounded-xl bg-white border border-[#E5E4DF] space-y-1">
          <div className="font-semibold text-[#111214]">方案 3 · 直连 Strava</div>
          <p className="text-[11px] text-[#5E626B] leading-snug">
            Strava 官方扩容审核排队中，如未满额可尝试直连；若提示名额已满请优先用方案 1 / 2。
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2.5 flex-wrap pt-0.5">
        {surface === 'dashboard' && onGoConnections && (
          <button
            type="button"
            onClick={onGoConnections}
            className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
          >
            前往连接中心上传 .FIT / 配置 →
          </button>
        )}
        {surface === 'connections' && onTriggerUpload && (
          <button
            type="button"
            onClick={onTriggerUpload}
            className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
          >
            立即上传原始 .FIT 文件
          </button>
        )}
        {onConnectStrava && (
          <button
            type="button"
            onClick={onConnectStrava}
            className="px-3.5 py-2 rounded-xl bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium transition-colors"
          >
            尝试直连 Strava
          </button>
        )}
      </div>
    </div>
  );
}
