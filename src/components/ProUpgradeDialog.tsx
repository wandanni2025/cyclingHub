import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiClient, type MembershipRuntimeConfig } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type { AthleteProfile } from '../types';
import { encodeQrMatrix, qrMatrixToSvgPath, renderQrPngDataUrl } from '../utils/qrCode';

interface ProUpgradeDialogProps {
  open: boolean;
  profile: AthleteProfile;
  trigger?: string;
  membershipConfig?: MembershipRuntimeConfig;
  onClose: () => void;
  onProfileUpdated: (p: AthleteProfile) => void;
}

export type PlanSku = 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year';

export function resolveDefaultProSku(
  membership?: AthleteProfile['membership'] | null,
  trigger?: string
): PlanSku {
  const t = String(trigger || '').toLowerCase();
  if (membership === 'pro_race') {
    return /year|annual/.test(t) ? 'pro_year' : 'pro_quarter';
  }
  if (membership === 'pro') {
    return 'pro_year';
  }
  // Free users: default to low-threshold ¥9.9 7-day trial/single-race icebreaker
  return 'pro_race';
}

const PLANS: Array<{
  sku: PlanSku;
  name: string;
  price: number;
  unit: string;
  badge: string;
  desc: string;
}> = [
  {
    sku: 'pro_race',
    name: 'Pro 7天体验卡',
    price: 9.9,
    unit: '/7天',
    badge: '破冰首选',
    desc: '单次备赛包 · 7 天完整 Pro',
  },
  {
    sku: 'pro_month',
    name: 'Pro 月卡',
    price: 19.9,
    unit: '/月',
    badge: '随用随开',
    desc: '30 天完整 Pro · 不自动续费',
  },
  {
    sku: 'pro_quarter',
    name: 'Pro 季卡',
    price: 49.9,
    unit: '/季',
    badge: '省 16%',
    desc: '折合 ¥16.6/月 · 覆盖完整备赛期',
  },
  {
    sku: 'pro_year',
    name: 'Pro 年卡',
    price: 99,
    unit: '/年',
    badge: '省 59%',
    desc: '折合 ¥8.25/月 · 全年 AI 私教陪伴',
  },
];

export function ProUpgradeDialog({
  open,
  profile,
  trigger,
  membershipConfig,
  onClose,
  onProfileUpdated,
}: ProUpgradeDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const redeemFormRef = useRef<HTMLFormElement>(null);
  const redeemInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);
  const titleId = useId();
  const redeemInputId = useId();
  const [selectedSku, setSelectedSku] = useState<PlanSku>(() =>
    resolveDefaultProSku(profile.membership, trigger)
  );
  const [redeemInput, setRedeemInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedWechat, setCopiedWechat] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);
  const [copiedMbdLink, setCopiedMbdLink] = useState(false);
  const [awaitingRedeemHint, setAwaitingRedeemHint] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isWechatBrowser = useMemo(
    () => typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent || ''),
    []
  );

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSelectedSku(resolveDefaultProSku(profile.membership, trigger));
      setAwaitingRedeemHint(false);
      setMsg(null);
    }
    wasOpenRef.current = open;
  }, [open, profile.membership, trigger]);

  const activePlan = PLANS.find((p) => p.sku === selectedSku) || PLANS[0];
  const directMbdUrl = membershipConfig?.mbdUrls?.[selectedSku] || '';
  const fallbackStoreUrl = membershipConfig?.mbdStoreUrl || '';
  const mbdBuyUrl = directMbdUrl || fallbackStoreUrl;

  const qrData = useMemo(() => {
    if (!mbdBuyUrl) return null;
    try {
      const matrix = encodeQrMatrix(mbdBuyUrl);
      const svg = qrMatrixToSvgPath(matrix, 3);
      const pngUrl = renderQrPngDataUrl(matrix, { scale: 8, quietZone: 3, darkColor: '#18181B', lightColor: '#FFFFFF' });
      return { svg, pngUrl };
    } catch {
      return null;
    }
  }, [mbdBuyUrl]);

  const handleMbdClick = (via: 'wechat_inapp' = 'wechat_inapp') => {
    analytics.track('pro_mbd_buy_click', {
      sku: selectedSku,
      price: activePlan.price,
      hasDirectUrl: Boolean(directMbdUrl),
      targetType: directMbdUrl ? 'sku' : 'store',
      via,
    });
    setAwaitingRedeemHint(true);
    window.setTimeout(() => {
      redeemFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      redeemInputRef.current?.focus({ preventScroll: true });
    }, 180);
  };

  const handleCopyMbdLink = async () => {
    if (!mbdBuyUrl) return;
    analytics.track('pro_mbd_link_copy', {
      sku: selectedSku,
      price: activePlan.price,
    });
    setAwaitingRedeemHint(true);
    try {
      await navigator.clipboard.writeText(mbdBuyUrl);
      setCopiedMbdLink(true);
      window.setTimeout(() => setCopiedMbdLink(false), 3500);
    } catch {
      setMsg({ type: 'ok', text: `请复制链接到微信内打开：${mbdBuyUrl}` });
    }
  };

  const handleSaveQrImage = () => {
    if (!qrData?.pngUrl) return;
    analytics.track('pro_mbd_qr_save', {
      sku: selectedSku,
      price: activePlan.price,
    });
    setAwaitingRedeemHint(true);
    const a = document.createElement('a');
    a.href = qrData.pngUrl;
    a.download = `CyclingHub_${selectedSku}_微信扫码购买.png`;
    a.click();
  };

  const handleCopyWechat = async () => {
    analytics.track('pro_earlybird_contact_copy', {
      channel: 'wechat',
      sku: selectedSku,
      price: activePlan.price,
    });
    try {
      await navigator.clipboard.writeText('18573242037');
      setCopiedWechat(true);
      window.setTimeout(() => setCopiedWechat(false), 2500);
    } catch {
      setMsg({ type: 'ok', text: '微信号：18573242037（请长按手动复制）' });
    }
  };

  const handleCopyApplyNote = async () => {
    const note = `你好，想领 CyclingHub「${activePlan.name}」(¥${activePlan.price}) 早鸟兑换码`;
    analytics.track('pro_earlybird_contact_copy', {
      channel: 'wechat_note',
      sku: selectedSku,
      price: activePlan.price,
    });
    try {
      await navigator.clipboard.writeText(note);
      setCopiedNote(true);
      window.setTimeout(() => setCopiedNote(false), 2500);
    } catch {
      setMsg({ type: 'ok', text: note });
    }
  };

  const handleRedeem = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    const clean = redeemInput.trim();
    if (!clean || busy) return;
    analytics.track('pro_redeem_submit', {
      codeLen: clean.length,
      selectedSku,
    });
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiClient.redeemCode(clean);
      analytics.track('pro_redeem_success', {
        sku: res.sku || selectedSku,
        label: res.label,
        days: res.days ?? null,
        extended: Boolean(res.extended),
      });
      onProfileUpdated(res.profile);
      const expText = res.proExpiresAt ? res.proExpiresAt.slice(0, 10) : res.profile.proExpiresAt?.slice(0, 10);
      setMsg({
        type: 'ok',
        text: res.extended
          ? `续费成功：已叠加「${res.label}」${expText ? `，有效期顺延至 ${expText}` : ''}`
          : `兑换成功：已开通「${res.label}」${expText ? `，有效期至 ${expText}` : ''}`,
      });
      setRedeemInput('');
    } catch (err: any) {
      analytics.track('pro_redeem_fail', { reason: analytics.classifyError(err) });
      setMsg({ type: 'err', text: err?.message || '兑换失败，请检查兑换码后重试' });
    } finally {
      setBusy(false);
    }
  };

  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';
  const showDevReset = Boolean(membershipConfig?.mockPayEnabled);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as any)}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      className="m-auto w-[min(94vw,44rem)] rounded-[22px] border-0 bg-[#F7F7F5] p-0 text-[#18181B] shadow-2xl"
    >
      <div className="px-6 pt-5 pb-4 bg-white border-b border-[#F2F2EE] flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold text-[#D94E1F] tracking-wide">
              PRO
            </span>
            <h1 id={titleId} className="text-lg font-semibold font-editorial text-[#18181B] tracking-tight">
              CyclingHub 会员
            </h1>
          </div>
          <p className="text-xs text-[#71717A] mt-1 leading-relaxed">
            课表库、多平台连接、手动日历排课与 Strava 摘要回写永久免费；Pro 解锁每日个性化排课、AI 教练全周期计划、六维全国分位与 AI 营养师
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] shrink-0"
        >
          ✕
        </button>
      </div>

      <div className="px-6 py-5 space-y-5 max-h-[78vh] overflow-y-auto">
        {isPro && (
          <div className="p-4 rounded-2xl bg-white flex items-center justify-between gap-3 flex-wrap text-xs">
            <div className="text-[#18181B] leading-relaxed">
              当前身份：<strong>{profile.membership === 'pro' ? 'Pro 会员' : 'Pro 7天体验卡'}</strong>
              {profile.proExpiresAt ? (
                <>
                  {' · 有效期至 '}
                  <span className="num-tabular font-semibold">{profile.proExpiresAt.slice(0, 10)}</span>
                </>
              ) : null}
              <span className="text-[#71717A]">（继续兑换自动顺延）</span>
            </div>
            {showDevReset && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await apiClient.resetToFree();
                    onProfileUpdated(res.profile);
                    setMsg({ type: 'ok', text: '已切回免费体验态（仅本地开发环境可用）' });
                  } catch (err: any) {
                    setMsg({ type: 'err', text: err?.message || '操作失败' });
                  }
                }}
                className="text-[#71717A] hover:text-[#18181B] underline shrink-0"
              >
                切回免费态预览
              </button>
            )}
          </div>
        )}

        {/* Mobile 1-Line Feature Summary Pills + Desktop 3-Card Detail */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:hidden text-[11px]">
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            ✓ 六维细分分位 + 无水印海报
          </span>
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            ✓ 个性化排课 + AI 教练全周期
          </span>
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            ✓ AI 灵活营养师
          </span>
        </div>

        <div className="hidden sm:grid sm:grid-cols-3 gap-3 text-xs">
          <div className="p-4 rounded-2xl bg-white">
            <div className="font-semibold text-[#18181B] mb-1">01 · 六边形能力图</div>
            <p className="text-[#71717A] leading-relaxed">
              解锁全部 6 维细分全国分位（Top X%）、第一短板 AI 诊断与纯净无水印成就卡。
            </p>
          </div>
          <div className="p-4 rounded-2xl bg-white">
            <div className="font-semibold text-[#18181B] mb-1">02 · 个性化排课与 AI 教练</div>
            <p className="text-[#71717A] leading-relaxed">
              按近期疲劳与 90 天短板每日智能推课、私教动态调课、GPX 路书地形分析与全周期计划。
            </p>
          </div>
          <div className="p-4 rounded-2xl bg-white">
            <div className="font-semibold text-[#18181B] mb-1">03 · AI 灵活营养师</div>
            <p className="text-[#71717A] leading-relaxed">
              结合骑行消耗与减脂/备赛目标动态分析下一顿吃什么，支持自由问答与复杂餐食拆解。
            </p>
          </div>
        </div>

        {/* Plan Selector */}
        <div className="space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {PLANS.map((p) => {
              const active = selectedSku === p.sku;
              return (
                <button
                  key={p.sku}
                  type="button"
                  onClick={() => {
                    analytics.track('pro_sku_select', { sku: p.sku });
                    setSelectedSku(p.sku);
                  }}
                  className={`text-left p-4 rounded-2xl transition-all relative ${
                    active
                      ? 'bg-white ring-1.5 ring-[#D94E1F]'
                      : 'bg-white/75 hover:bg-white'
                  }`}
                >
                  {p.badge && (
                    <span
                      className={`absolute -top-2 right-2.5 px-1.5 py-0.5 text-[10px] font-medium rounded ${
                        active ? 'bg-[#D94E1F] text-white' : 'bg-[#EFEFED] text-[#52525B]'
                      }`}
                    >
                      {p.badge}
                    </span>
                  )}
                  <div className="text-xs font-semibold text-[#18181B]">{p.name}</div>
                  <div className="mt-2 flex items-baseline gap-0.5">
                    <span className="text-xl font-bold text-[#18181B] num-tabular">¥{p.price}</span>
                    <span className="text-[11px] text-[#A1A1AA]">{p.unit}</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-[#71717A] leading-snug">{p.desc}</div>
                </button>
              );
            })}
          </div>
          {!isPro && (
            <p className="text-[11px] text-[#71717A] px-1">
              首次开通推荐先试 <strong className="text-[#D94E1F] font-semibold">¥9.9 体验 7 天完整 Pro</strong> · 随时可叠加升级季/年卡（自动顺延天数）
            </p>
          )}
        </div>

        {/* Step 1: WeChat-Only Purchase (QR Scan or Copy Link to WeChat) */}
        <div className="p-5 rounded-2xl bg-white space-y-3.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#EFEFED] text-[#18181B] text-[11px] font-semibold num-tabular">
                1
              </span>
              <span className="text-xs font-semibold text-[#18181B]">
                微信内免注册购买（自动发放兑换码）
              </span>
            </div>
            <span className="text-[11px] text-[#D94E1F] font-medium">
              请务必通过微信打开 · 免手机验证码登录
            </span>
          </div>

          {mbdBuyUrl ? (
            <div className="space-y-3">
              {isWechatBrowser ? (
                <a
                  href={mbdBuyUrl}
                  onClick={() => handleMbdClick('wechat_inapp')}
                  className="btn-primary flex items-center justify-center gap-1.5 w-full py-2.5 px-4 rounded-xl font-medium text-sm"
                >
                  <span>
                    微信内一键购买「{activePlan.name}」
                    <span className="num-tabular ml-1">¥{activePlan.price}</span>
                  </span>
                  <span aria-hidden="true">→</span>
                </a>
              ) : (
                <div className="rounded-2xl bg-[#F7F7F5] p-4 flex flex-col sm:flex-row items-center sm:items-start gap-4">
                  {qrData && (
                    <div className="shrink-0 flex flex-col items-center">
                      <div className="w-[128px] h-[128px] rounded-xl bg-white p-1.5 shadow-2xs flex items-center justify-center">
                        {qrData.pngUrl ? (
                          <img
                            src={qrData.pngUrl}
                            alt={`${activePlan.name} 微信扫码购买二维码`}
                            onContextMenu={() =>
                              analytics.track('pro_mbd_qr_save', {
                                sku: selectedSku,
                                price: activePlan.price,
                                via: 'longpress',
                              })
                            }
                            className="w-full h-full object-contain select-auto"
                          />
                        ) : (
                          <svg
                            viewBox={`0 0 ${qrData.svg.viewBoxSize} ${qrData.svg.viewBoxSize}`}
                            className="w-full h-full"
                            aria-label={`${activePlan.name} 微信扫码购买二维码`}
                          >
                            <rect width={qrData.svg.viewBoxSize} height={qrData.svg.viewBoxSize} fill="#FFFFFF" />
                            <path d={qrData.svg.pathD} fill="#18181B" />
                          </svg>
                        )}
                      </div>
                      <span className="mt-1.5 text-[11px] font-medium text-[#18181B]">
                        微信扫一扫 · <span className="text-[#D94E1F] num-tabular font-semibold">¥{activePlan.price}</span>
                      </span>
                    </div>
                  )}

                  <div className="flex-1 min-w-0 space-y-2.5 text-center sm:text-left">
                    <div className="text-sm font-semibold text-[#18181B]">
                      购买「{activePlan.name}」
                      <span className="text-[#D94E1F] num-tabular ml-1.5">¥{activePlan.price}</span>
                      <span className="text-xs font-normal text-[#71717A] ml-1">{activePlan.unit}</span>
                    </div>
                    <ol className="text-[11px] text-[#71717A] leading-relaxed space-y-1 list-decimal list-inside">
                      <li>
                        <strong className="text-[#18181B] font-medium">电脑端</strong>直接用手机微信扫左侧二维码；<strong className="text-[#18181B] font-medium">手机浏览器</strong>点下方复制链接发到微信点开（或保存二维码用微信扫一扫相册）
                      </li>
                      <li>
                        微信内免手机号登录直接支付，付款后在<strong className="text-[#18181B] font-medium">「面包多」公众号推送</strong>复制兑换码
                      </li>
                      <li>粘贴到下方第 2 步点击「立即激活」秒开 Pro</li>
                    </ol>

                    <div className="pt-0.5 flex items-center justify-center sm:justify-start gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={handleCopyMbdLink}
                        className="btn-primary px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1"
                      >
                        <span>{copiedMbdLink ? '✓ 已复制！去微信粘贴打开即可支付' : '复制购买链接，去微信打开'}</span>
                      </button>
                      {qrData?.pngUrl && (
                        <button
                          type="button"
                          onClick={handleSaveQrImage}
                          className="btn-surface px-3 py-2 rounded-lg text-xs font-medium"
                        >
                          保存二维码图片
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-[#71717A] px-1">
                <span>
                  扫码不便也可直接加微信{' '}
                  <span className="num-tabular font-display text-[#18181B] font-medium select-all">18573242037</span> 领兑换码
                </span>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleCopyWechat}
                    className="text-[#D94E1F] hover:underline font-medium"
                  >
                    {copiedWechat ? '微信号已复制 ✓' : '复制微信号'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyApplyNote}
                    className="text-[#52525B] hover:text-[#18181B] hover:underline"
                  >
                    {copiedNote ? '备注已复制 ✓' : '复制套餐备注'}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-[#F7F7F5] px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div className="text-xs text-[#71717A] leading-relaxed">
                <div className="font-semibold text-[#18181B]">
                  加微信{' '}
                  <span className="num-tabular font-display text-[#D94E1F] select-all">18573242037</span> 领早鸟码
                </div>
                <div className="mt-0.5 text-[11px]">
                  当前所选：「{activePlan.name}」<span className="num-tabular font-medium text-[#18181B]">¥{activePlan.price}</span>，领码后在下方第 2 步秒开 Pro
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyWechat}
                  className="btn-primary flex-1 sm:flex-none inline-flex items-center justify-center px-3 py-2 rounded-lg text-xs font-medium"
                >
                  {copiedWechat ? '微信号已复制 ✓' : '复制微信号'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyApplyNote}
                  className="btn-surface flex-1 sm:flex-none inline-flex items-center justify-center px-2.5 py-2 rounded-lg text-xs font-medium"
                >
                  {copiedNote ? '备注已复制 ✓' : '复制套餐备注'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Step 2: Redeem code activation */}
        <form
          ref={redeemFormRef}
          onSubmit={handleRedeem}
          className={`p-5 rounded-2xl space-y-2.5 transition-all ${
            awaitingRedeemHint ? 'bg-[#FFFBF9] ring-1.5 ring-[#D94E1F]/40' : 'bg-white'
          }`}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label htmlFor={redeemInputId} className="flex items-center gap-2 text-xs font-semibold text-[#18181B]">
              <span
                className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-semibold num-tabular ${
                  awaitingRedeemHint ? 'bg-[#D94E1F] text-white' : 'bg-[#EFEFED] text-[#18181B]'
                }`}
              >
                2
              </span>
              <span>粘贴兑换码，秒开 / 顺延 Pro</span>
            </label>
            <span className="text-[11px] text-[#A1A1AA]">忽略大小写与空格</span>
          </div>
          {awaitingRedeemHint && (
            <p className="text-[11px] text-[#D94E1F] leading-relaxed bg-[#FFF4F0] px-3 py-2 rounded-xl">
              付款后请复制面包多页面的 <span className="font-display font-semibold">CHY-...</span> 兑换码粘贴至此，点击「立即激活」秒开 Pro（也可在微信「面包多」公众号消息中查看）。
            </p>
          )}
          <div className="flex gap-2">
            <input
              ref={redeemInputRef}
              id={redeemInputId}
              type="text"
              value={redeemInput}
              onChange={(e) => setRedeemInput(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="例如 CHY-XXXX-XXXX"
              className="field flex-1 min-w-0 px-3.5 py-2.5 rounded-xl text-sm font-display tracking-wider"
            />
            <button
              type="submit"
              disabled={busy || !redeemInput.trim()}
              className="btn-primary px-5 py-2.5 rounded-xl text-sm font-medium disabled:opacity-40 shrink-0"
            >
              {busy ? '核销中…' : '立即激活'}
            </button>
          </div>
        </form>

        {msg && (
          <div
            role="status"
            className={`p-3.5 rounded-xl text-xs leading-relaxed ${
              msg.type === 'ok'
                ? 'bg-white text-[#18181B]'
                : 'bg-[#FEF2F0] text-[#B42318]'
            }`}
          >
            {msg.text}
          </div>
        )}
      </div>
    </dialog>
  );
}
