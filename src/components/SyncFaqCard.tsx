import { analytics } from '../services/analytics';

interface SyncFaqCardProps {
  onUploadFit?: () => void;
  onSyncIcu?: () => void;
  icuConnected?: boolean;
  syncingIcu?: boolean;
}

interface SyncFaqItem {
  id: string;
  tag: string;
  question: string;
  answer: string;
  tip?: string;
  action?: 'icu_settings' | 'upload_fit' | 'resync_icu';
}

const SYNC_FAQ_ITEMS: SyncFaqItem[] = [
  {
    id: 'zwift_missing',
    tag: '最常见',
    question: '为什么同步 Intervals.icu 后单单丢了 Zwift 骑行，或跳过了很多记录？',
    answer:
      '通常有两个原因：① Garmin 官方不向第三方转发非佳明设备录制的活动（如 Zwift）；② Strava API 协议锁死第三方转发，Intervals.icu 里的 Strava 记录只返回空占位，同步时会被自动跳过。',
    tip: '30 秒根治：打开 Intervals.icu → Settings → Zwift 点 Connect，勾选 Download activities 与 Upload planned workouts，再点一次 Download Old Data 即可一键补回近 1 年 Zwift 并自动覆盖占位，以后骑完零手工操作。',
    action: 'icu_settings',
  },
  {
    id: 'stale_date',
    tag: '同步停更',
    question: '为什么点「同步」后日期还停在以前，没有拉到最新骑行？',
    answer:
      'CyclingHub 拉取的是你 Intervals.icu 账户里已有的数据。若最新日期停留在几周前，说明码表或骑行台到 Intervals.icu 的自动上传已经断开（或此前只是手动上传过历史文件）。',
    tip: '先到 Intervals.icu 检查 Garmin / 高驰 / Wahoo / Zwift 直连是否处于开启状态，或直接在本页批量导入 .FIT / .ZIP 补齐缺失日期。',
    action: 'upload_fit',
  },
  {
    id: 'strava_capacity',
    tag: 'Strava',
    question: '为什么目前无法直接授权绑定 Strava？',
    answer:
      'Strava 对新接入应用默认限制 10 名活跃授权名额，首批名额已满，目前正在等待官方扩容审核。',
    tip: '推荐使用 Intervals.icu 直连码表 / Zwift（不受 Strava 协议限制，还能解锁全国同组百分位对比），或直接批量上传 .fit / .fit.gz / .zip 原文件，所有分析功能完全一致。',
    action: 'icu_settings',
  },
  {
    id: 'domestic_devices',
    tag: '国产码表',
    question: '佳明国区 / 迈金 / 迹驰 / 顽鹿 / 行者 / 黑鸟怎么同步最省事？',
    answer:
      '国际佳明、高驰、Wahoo、Zwift 可在 Intervals.icu 一次绑定后永久自动双向同步；佳明国区及迈金、迹驰、顽鹿、行者、黑鸟用户可直接从 App 导出 .fit / .fit.gz 或整包 .zip。',
    tip: '直接将多个文件或整包 .zip 拖进上方「批量原文件直传」区域，系统会自动按文件指纹去重，支持一次批量导入几十场。',
    action: 'upload_fit',
  },
  {
    id: 'no_power_or_radar',
    tag: '功率与雷达',
    question: '没有功率计能同步吗？为什么同步后六维雷达数值偏低？',
    answer:
      '没有功率计也可以导入：纯心率 / GPS 的 .fit / .fit.gz 会按心率与时长估算训练负荷与热量消耗，训练日历、营养和 AI 教练都能正常使用。',
    tip: '若刚在 Intervals.icu 补齐了历史数据或刚开启 Zwift / 码表直连，点一次「同步骑行」即可自动补拉年度 1Hz 峰值功率流并刷新六维雷达。',
    action: 'resync_icu',
  },
];

export function SyncFaqCard({
  onUploadFit,
  onSyncIcu,
  icuConnected = false,
  syncingIcu = false,
}: SyncFaqCardProps) {
  return (
    <section id="sync-faq" className="bg-white rounded-[20px] p-5 sm:p-8 space-y-4 scroll-mt-20">
      <div className="flex items-baseline justify-between gap-3 flex-wrap pb-3.5 border-b border-[#F2F2EE]">
        <div className="space-y-1">
          <h3 className="text-[15px] sm:text-base font-semibold text-[#18181B] tracking-tight">
            数据同步常见问题
          </h3>
          <p className="text-xs text-[#8A8A93]">
            遇到丢 Zwift、同步停更、Strava 限额或国产码表导入问题，点开对应条目 1 分钟排查
          </p>
        </div>
        <a
          href="https://intervals.icu/settings"
          target="_blank"
          rel="noreferrer"
          onClick={() => analytics.track('sync_faq_action', { action: 'header_icu_settings' })}
          className="text-xs font-medium text-[#71717A] hover:text-[#D94E1F] transition-colors shrink-0"
        >
          Intervals.icu 设置 ↗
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
                  {item.tag}
                </span>
                <span className="text-[13px] sm:text-sm font-medium text-[#18181B] group-hover:text-[#D94E1F] transition-colors leading-snug">
                  {item.question}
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
              <p>{item.answer}</p>
              {item.tip && (
                <p className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 text-[#3F3F46]">
                  {item.tip}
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
                    前往 Intervals.icu → Settings 绑定码表 / Zwift ↗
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
                    选择 .FIT / .ZIP 文件批量导入 →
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
                    {syncingIcu ? '正在同步…' : '立即重新同步 Intervals.icu →'}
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
