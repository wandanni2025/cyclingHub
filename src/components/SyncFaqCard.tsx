import { useI18n } from '../i18n';
import { analytics } from '../services/analytics';
import { MobileStubRescueTabs } from './StravaStubNoticeCard';

interface SyncFaqCardProps {
  onUploadFit?: () => void;
  onSyncIcu?: () => void;
  icuConnected?: boolean;
  syncingIcu?: boolean;
}

interface SyncFaqItem {
  id: string;
  tagZh: string;
  tagEn: string;
  questionZh: string;
  questionEn: string;
  answerZh: string;
  answerEn: string;
  tipZh?: string;
  tipEn?: string;
  action?: 'icu_settings' | 'upload_fit' | 'resync_icu';
}

const SYNC_FAQ_ITEMS: SyncFaqItem[] = [
  {
    id: 'zwift_missing',
    tagZh: '最常见',
    tagEn: 'Most Common',
    questionZh: '为什么同步 Intervals.icu 后单单丢了 Zwift 骑行，或跳过了很多记录？',
    questionEn: 'Why are my Zwift rides missing or skipped when syncing from Intervals.icu?',
    answerZh:
      'Garmin 官方不向第三方转发非佳明设备录制的活动（如 Zwift）；Strava API 限制第三方转发功率流，Intervals.icu 内的 Strava 记录仅返回空占位。',
    answerEn:
      'Garmin does not forward third-party activities (like Zwift), and Strava API terms restrict forwarding power streams so Strava entries in Intervals.icu appear as empty stubs.',
  },
  {
    id: 'stale_date',
    tagZh: '同步停更',
    tagEn: 'Stale Sync',
    questionZh: '为什么点「同步」后日期还停在以前，没有拉到最新骑行？',
    questionEn: 'Why did clicking Sync not pull in my most recent rides?',
    answerZh:
      'CyclingHub 拉取的是你 Intervals.icu 账户里已有的数据。若最新日期停留在几周前，说明码表或骑行台到 Intervals.icu 的自动上传已经断开（或此前只是手动上传过历史文件）。',
    answerEn:
      'CyclingHub reads whatever activities exist inside your Intervals.icu account. If the latest date is weeks old, your head unit or indoor trainer app stopped uploading to Intervals.icu.',
    tipZh:
      '先到 Intervals.icu 检查 Garmin / 高驰 / Wahoo / Zwift 直连是否处于开启状态，或直接在本页批量导入 .FIT / .ZIP 补齐缺失日期。',
    tipEn:
      'Verify that your Garmin / COROS / Wahoo / Zwift connection is active in Intervals.icu Settings, or batch-upload .FIT / .ZIP files above to fill any gaps.',
    action: 'upload_fit',
  },
  {
    id: 'strava_capacity',
    tagZh: 'Strava',
    tagEn: 'Strava',
    questionZh: '为什么目前无法直接授权绑定 Strava？',
    questionEn: 'Why is direct Strava OAuth temporarily waitlisted?',
    answerZh:
      'Strava 对新接入应用默认限制 10 名活跃授权名额，首批名额已满，目前正在等待官方扩容审核。',
    answerEn:
      'New Strava API apps start with a default cap of 10 active athletes. Our initial slots are full while we await Strava\'s official capacity expansion review.',
    tipZh:
      '推荐使用 Intervals.icu 直连码表 / Zwift（不受 Strava 协议限制，还能解锁全国同组百分位对比），或直接批量上传 .fit / .fit.gz / .zip 原文件，所有分析功能完全一致。',
    tipEn:
      'In the meantime, connect your head unit or Zwift through Intervals.icu (which also includes your rides in anonymous cohort benchmarks — Strava data is strictly excluded) or upload raw .fit / .fit.gz / .zip files for identical power analytics.',
    action: 'icu_settings',
  },
  {
    id: 'domestic_devices',
    tagZh: '国产码表',
    tagEn: 'Head Units',
    questionZh: '佳明国区 / 迈金 / 迹驰 / 顽鹿 / 行者 / 黑鸟怎么同步最省事？',
    questionEn: 'What is the easiest way to sync Garmin, Wahoo, COROS, Magene, iGPSPORT, or Bryton?',
    answerZh:
      '国际佳明、高驰、Wahoo、Zwift 可在 Intervals.icu 一次绑定后永久自动双向同步；佳明国区及迈金、迹驰、顽鹿、行者、黑鸟用户可直接从 App 导出 .fit / .fit.gz 或整包 .zip。',
    answerEn:
      'Garmin Global, COROS, Wahoo, and Zwift sync automatically two-way via Intervals.icu once linked. For Garmin China, Magene, iGPSPORT, Bryton, or offline exports, simply export .fit / .fit.gz files or a .zip archive from the companion app.',
    tipZh:
      '直接将多个文件或整包 .zip 拖进上方「批量原文件直传」区域，系统会自动按文件指纹去重，支持一次批量导入几十场。',
    tipEn:
      'Drag multiple .fit files or a whole .zip folder into the Batch Upload card above — we deduplicate by file hash automatically.',
    action: 'upload_fit',
  },
  {
    id: 'no_power_or_radar',
    tagZh: '功率与雷达',
    tagEn: 'Power & Radar',
    questionZh: '没有功率计能同步吗？为什么同步后六维雷达数值偏低？',
    questionEn: 'Can I sync rides without a power meter? Why do my 6-axis scores look low?',
    answerZh:
      '没有功率计也可以导入：纯心率 / GPS 的 .fit / .fit.gz 会按心率与时长估算训练负荷与热量消耗，训练日历、营养和训练私教都能正常使用。',
    answerEn:
      'Yes — HR/GPS-only .fit / .fit.gz files still estimate training load and calories so your Calendar, Fueling, and Coach all work smoothly.',
    tipZh:
      '若刚在 Intervals.icu 补齐了历史数据或刚开启 Zwift / 码表直连，点一次「同步骑行」即可自动补拉年度 1Hz 峰值功率流并刷新六维雷达。',
    tipEn:
      'If you just linked a new head unit or backfilled history in Intervals.icu, click Sync Rides to pull 1Hz peak power streams and refresh your 6-axis Power Profile.',
    action: 'resync_icu',
  },
];

export function SyncFaqCard({
  onUploadFit,
  onSyncIcu,
  icuConnected = false,
  syncingIcu = false,
}: SyncFaqCardProps) {
  const { isEn, pick } = useI18n();

  return (
    <section id="sync-faq" className="bg-white rounded-[20px] p-5 sm:p-8 space-y-4 scroll-mt-20">
      <div className="flex items-baseline justify-between gap-3 flex-wrap pb-3.5 border-b border-[#F2F2EE]">
        <div className="space-y-1">
          <h3 className="text-[15px] sm:text-base font-semibold text-[#18181B] tracking-tight">
            {pick('数据同步常见问题', 'Sync Troubleshooting & FAQ')}
          </h3>
          <p className="text-xs text-[#8A8A93]">
            {pick(
              '遇到丢 Zwift、同步停更、Strava 限额或国产码表导入问题，点开对应条目 1 分钟排查',
              'Quick fixes for missing Zwift rides, stale sync dates, Strava capacity limits, and .FIT imports'
            )}
          </p>
        </div>
        <a
          href="https://intervals.icu/settings"
          target="_blank"
          rel="noreferrer"
          onClick={() => analytics.track('sync_faq_action', { action: 'header_icu_settings' })}
          className="text-xs font-medium text-[#71717A] hover:text-[#D94E1F] transition-colors shrink-0"
        >
          {pick('Intervals.icu 设置 ↗', 'Intervals.icu Settings ↗')}
        </a>
      </div>

      <div className="divide-y divide-[#F2F2EE]">
        {SYNC_FAQ_ITEMS.map((item, idx) => (
          <details
            key={item.id}
            name="sync-faq"
            open={idx === 0}
            className="group py-3 first:pt-1 last:pb-0"
            onToggle={(e) => {
              if ((e.currentTarget as HTMLDetailsElement).open) {
                analytics.track('sync_faq_open', { itemId: item.id });
              }
            }}
          >
            <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer flex items-center justify-between gap-3 py-1 select-none touch-manipulation">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`text-[10px] font-medium px-2 py-0.5 rounded-full shrink-0 ${
                    idx === 0
                      ? 'bg-[#FAF6F2] text-[#D94E1F]'
                      : 'bg-[#F5F5F2] text-[#71717A]'
                  }`}
                >
                  {isEn ? item.tagEn : item.tagZh}
                </span>
                <span className="text-[13px] sm:text-sm font-medium text-[#18181B] group-hover:text-[#D94E1F] transition-colors leading-snug">
                  {isEn ? item.questionEn : item.questionZh}
                </span>
              </div>
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                className="text-[#A1A1AA] shrink-0 transition-transform duration-150 group-open:rotate-180"
              >
                <path
                  d="M4 6l4 4 4-4"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </summary>

            <div className="pt-2.5 pb-1 pl-0 sm:pl-1 space-y-2.5 text-xs text-[#52525B] leading-relaxed">
              <p>{isEn ? item.answerEn : item.answerZh}</p>
              {item.id === 'zwift_missing' && (
                <MobileStubRescueTabs
                  surface="sync_faq"
                  compact
                  syncing={syncingIcu}
                  onResync={icuConnected && onSyncIcu ? () => {
                    analytics.track('sync_faq_action', { itemId: item.id, action: 'resync_icu' });
                    onSyncIcu();
                  } : undefined}
                  onUploadFit={onUploadFit ? () => {
                    analytics.track('sync_faq_action', { itemId: item.id, action: 'upload_fit' });
                    onUploadFit();
                  } : undefined}
                  uploadLabel={pick('上传 .FIT / .ZIP', 'Upload .FIT / .ZIP')}
                />
              )}
              {(isEn ? item.tipEn : item.tipZh) && (
                <p className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 text-[#3F3F46]">
                  {isEn ? item.tipEn : item.tipZh}
                </p>
              )}
              {item.action === 'icu_settings' && (
                <div className="pt-0.5">
                  <a
                    href="https://intervals.icu/settings"
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => analytics.track('sync_faq_action', { itemId: item.id, action: 'icu_settings' })}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#D94E1F] hover:underline"
                  >
                    {pick('前往 Intervals.icu → Settings 绑定码表 / Zwift ↗', 'Open Intervals.icu → Settings to link head unit / Zwift ↗')}
                  </a>
                </div>
              )}
              {item.action === 'upload_fit' && onUploadFit && (
                <div className="pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('sync_faq_action', { itemId: item.id, action: 'upload_fit' });
                      onUploadFit();
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#D94E1F] hover:underline"
                  >
                    {pick('选择 .FIT / .ZIP 文件批量导入 →', 'Select .FIT / .ZIP files to import →')}
                  </button>
                </div>
              )}
              {item.action === 'resync_icu' && icuConnected && onSyncIcu && (
                <div className="pt-0.5">
                  <button
                    type="button"
                    disabled={syncingIcu}
                    onClick={() => {
                      analytics.track('sync_faq_action', { itemId: item.id, action: 'resync_icu' });
                      onSyncIcu();
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#D94E1F] hover:underline disabled:opacity-50"
                  >
                    {syncingIcu
                      ? pick('正在同步…', 'Syncing…')
                      : pick('立即重新同步 Intervals.icu →', 'Re-sync Intervals.icu now →')}
                  </button>
                </div>
              )}
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
