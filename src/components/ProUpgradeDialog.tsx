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
export type PlanCodePrefix = 'CHR' | 'CHM' | 'CHQ' | 'CHY';

export interface PendingProCheckout {
  sku: PlanSku;
  name: string;
  price: number;
  codePrefix: PlanCodePrefix;
  ts: number;
}

export const PENDING_PRO_CHECKOUT_KEY = 'cycling_hub_pending_pro_v1';
export const PENDING_PRO_TTL_MS = 2 * 60 * 60 * 1000;

interface PlanSpec {
  sku: PlanSku;
  codePrefix: PlanCodePrefix;
  name: string;
  shortName: string;
  price: number;
  unit: string;
  badge: string;
  desc: string;
}

const PLANS: PlanSpec[] = [
  {
    sku: 'pro_race',
    codePrefix: 'CHR',
    name: 'Pro 7天体验卡',
    shortName: '7天体验卡',
    price: 9.9,
    unit: '/7天',
    badge: '破冰首选',
    desc: '7 天完整 Pro 全部权益',
  },
  {
    sku: 'pro_month',
    codePrefix: 'CHM',
    name: 'Pro 月卡',
    shortName: 'Pro 月卡',
    price: 19.9,
    unit: '/月',
    badge: '随用随开',
    desc: '30 天完整 Pro · 不自动续费',
  },
  {
    sku: 'pro_quarter',
    codePrefix: 'CHQ',
    name: 'Pro 季卡',
    shortName: 'Pro 季卡',
    price: 49.9,
    unit: '/季',
    badge: '省 16%',
    desc: '折 ¥16.6/月 · 覆盖备赛周期',
  },
  {
    sku: 'pro_year',
    codePrefix: 'CHY',
    name: 'Pro 年卡',
    shortName: 'Pro 年卡',
    price: 99,
    unit: '/年',
    badge: '省 59%',
    desc: '折 ¥8.25/月 · 全年 AI 私教',
  },
];

export function getPlanCodePrefix(sku: PlanSku): PlanCodePrefix {
  return PLANS.find((p) => p.sku === sku)?.codePrefix || 'CHR';
}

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

export function readPendingProCheckout(nowMs = Date.now()): PendingProCheckout | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PENDING_PRO_CHECKOUT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingProCheckout>;
    if (
      !parsed ||
      typeof parsed.sku !== 'string' ||
      typeof parsed.ts !== 'number' ||
      !Number.isFinite(parsed.ts)
    ) {
      return null;
    }
    if (nowMs - parsed.ts > PENDING_PRO_TTL_MS || parsed.ts > nowMs + 60_000) {
      window.localStorage.removeItem(PENDING_PRO_CHECKOUT_KEY);
      return null;
    }
    const matched = PLANS.find((p) => p.sku === parsed.sku);
    if (!matched) return null;
    return {
      sku: matched.sku,
      name: matched.name,
      price: matched.price,
      codePrefix: matched.codePrefix,
      ts: parsed.ts,
    };
  } catch {
    return null;
  }
}

export function writePendingProCheckout(sku: PlanSku, nowMs = Date.now()): PendingProCheckout {
  const plan = PLANS.find((p) => p.sku === sku) || PLANS[0];
  const record: PendingProCheckout = {
    sku: plan.sku,
    name: plan.name,
    price: plan.price,
    codePrefix: plan.codePrefix,
    ts: nowMs,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PENDING_PRO_CHECKOUT_KEY, JSON.stringify(record));
    } catch {
      // ignore storage quota errors
    }
  }
  return record;
}

export function clearPendingProCheckout(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PENDING_PRO_CHECKOUT_KEY);
  } catch {
    // ignore
  }
}

export function ProUpgradeDialog({
  open,
  profile,
  trigger,
  membershipConfig,
  onClose,
  onProfileUpdated,
}: ProUpgradeDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const paySectionRef = useRef<HTMLDivElement>(null);
  const redeemFormRef = useRef<HTMLFormElement>(null);
  const redeemInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);
  const pulseTimerRef = useRef<number | null>(null);
  const titleId = useId();
  const redeemInputId = useId();

  const [selectedSku, setSelectedSku] = useState<PlanSku>(() =>
    resolveDefaultProSku(profile.membership, trigger)
  );
  const [redeemInput, setRedeemInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [skuPulse, setSkuPulse] = useState(false);
  const [copiedWechat, setCopiedWechat] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);
  const [copiedMbdLink, setCopiedMbdLink] = useState(false);
  const [awaitingRedeemHint, setAwaitingRedeemHint] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isWechatBrowser = useMemo(
    () => typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent || ''),
    []
  );
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  // Safari progressive enhancement for <dialog closedby="any"> light dismiss (Modern Web Guidance: dialog)
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = dialog.open && isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && dialog.open && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const pending = !isPro ? readPendingProCheckout() : null;
      const initialSku = pending?.sku || resolveDefaultProSku(profile.membership, trigger);
      setSelectedSku(initialSku);
      setAwaitingRedeemHint(Boolean(pending) || trigger === 'pending_redeem_banner');
      setMsg(null);
      if (trigger === 'pending_redeem_banner') {
        window.setTimeout(() => {
          redeemInputRef.current?.focus({ preventScroll: false });
        }, 80);
      }
    }
    wasOpenRef.current = open;
  }, [open, profile.membership, trigger, isPro]);

  // When user switches back from WeChat while dialog is still open, auto-focus redeem input
  useEffect(() => {
    if (!open || !awaitingRedeemHint) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        redeemInputRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [open, awaitingRedeemHint]);

  const activePlan = PLANS.find((p) => p.sku === selectedSku) || PLANS[0];
  const directMbdUrl = membershipConfig?.mbdUrls?.[selectedSku] || '';
  const fallbackStoreUrl = membershipConfig?.mbdStoreUrl || '';
  const mbdBuyUrl = directMbdUrl || fallbackStoreUrl;

  const qrData = useMemo(() => {
    if (!mbdBuyUrl) return null;
    try {
      const matrix = encodeQrMatrix(mbdBuyUrl);
      const svg = qrMatrixToSvgPath(matrix, 3);
      const pngUrl = renderQrPngDataUrl(matrix, {
        scale: 8,
        quietZone: 3,
        darkColor: '#18181B',
        lightColor: '#FFFFFF',
      });
      return { svg, pngUrl };
    } catch {
      return null;
    }
  }, [mbdBuyUrl]);

  const handleSelectSku = (sku: PlanSku) => {
    analytics.track('pro_sku_select', { sku });
    setSelectedSku(sku);
    setCopiedMbdLink(false);
    if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
    setSkuPulse(true);
    pulseTimerRef.current = window.setTimeout(() => setSkuPulse(false), 450);

    // On tiny short viewports (< 600px height), ensure payment CTA card stays in view after tapping a plan
    if (typeof window !== 'undefined' && window.innerHeight < 640) {
      paySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const markPendingCheckout = () => {
    if (!isPro) {
      writePendingProCheckout(selectedSku);
    }
    setAwaitingRedeemHint(true);
  };

  const handleMbdClick = (via: 'wechat_inapp' = 'wechat_inapp') => {
    analytics.track('pro_mbd_buy_click', {
      sku: selectedSku,
      price: activePlan.price,
      hasDirectUrl: Boolean(directMbdUrl),
      targetType: directMbdUrl ? 'sku' : 'store',
      via,
    });
    markPendingCheckout();
    window.setTimeout(() => {
      redeemFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      redeemInputRef.current?.focus({ preventScroll: true });
    }, 180);
  };

  const handleCopyMbdLink = async () => {
    if (!mbdBuyUrl) return;
    analytics.track('pro_mbd_link_copy', {
      sku: selectedSku,
      price: activePlan.price,
    });
    markPendingCheckout();
    try {
      await navigator.clipboard.writeText(mbdBuyUrl);
      setCopiedMbdLink(true);
      window.setTimeout(() => setCopiedMbdLink(false), 4500);
    } catch {
      setMsg({ type: 'ok', text: `请长按复制链接到微信内打开：${mbdBuyUrl}` });
    }
  };

  const handleSaveQrImage = () => {
    if (!qrData?.pngUrl) return;
    analytics.track('pro_mbd_qr_save', {
      sku: selectedSku,
      price: activePlan.price,
    });
    markPendingCheckout();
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
    const note = `你好，想领 CyclingHub「${activePlan.name}」(¥${activePlan.price}) 兑换码`;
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

  const handlePasteFromClipboard = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      redeemInputRef.current?.focus();
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        redeemInputRef.current?.focus();
        return;
      }
      // Extract CH[RMQY]-XXXX-XXXX token if user copied a full notification paragraph
      const tokenMatch = text.match(/\bCH[RMQY][-\s]?[2-9A-HJ-NP-Z]{4}[-\s]?[2-9A-HJ-NP-Z]{4}\b/i);
      setRedeemInput(tokenMatch ? tokenMatch[0].toUpperCase() : text);
      redeemInputRef.current?.focus();
    } catch {
      redeemInputRef.current?.focus();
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
      clearPendingProCheckout();
      setAwaitingRedeemHint(false);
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
      className="m-auto w-[min(95vw,52rem)] rounded-[22px] border-0 bg-[#F7F7F5] p-0 text-[#18181B] shadow-2xl"
    >
      {/* Compact Header — saves vertical budget so Payment CTA & QR fit on Screen 1 */}
      <div className="px-4 sm:px-6 py-3.5 bg-white border-b border-[#F2F2EE] flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-semibold text-[#D94E1F] tracking-wide">PRO</span>
            <h1 id={titleId} className="text-base sm:text-lg font-semibold font-editorial text-[#18181B] tracking-tight">
              CyclingHub 会员
            </h1>
            <span className="hidden sm:inline text-xs text-[#71717A]">
              · 课表库、同步与手动排课永久免费
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] shrink-0"
        >
          ✕
        </button>
      </div>

      <div className="px-4 sm:px-6 py-3.5 sm:py-4 space-y-3 max-h-[calc(90dvh-3.75rem)] overflow-y-auto">
        {isPro && (
          <div className="px-3.5 py-2.5 rounded-xl bg-white flex items-center justify-between gap-3 flex-wrap text-xs">
            <div className="text-[#18181B]">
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

        {/* Mobile 1-Line Feature Summary Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar md:hidden text-[11px]">
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            ✓ 六维细分分位 & 无水印卡
          </span>
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            ✓ 每日推课 & AI 全周期私教
          </span>
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            ✓ AI 灵活营养师
          </span>
        </div>

        {/* 2-Column Desktop / Compact Stack Mobile — 100% Screen-1 Checkout */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 sm:gap-4 items-start">
          {/* Left Column: 2x2 Plan Selector + Desktop Benefits Summary */}
          <div className="md:col-span-7 space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:gap-2.5">
              {PLANS.map((p) => {
                const active = selectedSku === p.sku;
                return (
                  <button
                    key={p.sku}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectSku(p.sku)}
                    className={`text-left p-2.5 sm:p-3.5 rounded-2xl transition-all relative ${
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
                    <div className="mt-1 sm:mt-1.5 flex items-baseline gap-0.5">
                      <span className="text-lg sm:text-xl font-bold text-[#18181B] num-tabular">
                        ¥{p.price}
                      </span>
                      <span className="text-[11px] text-[#A1A1AA]">{p.unit}</span>
                    </div>
                    <div className="mt-0.5 sm:mt-1 text-[11px] text-[#71717A] leading-snug truncate">
                      {p.desc}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Desktop Compact Editorial Benefits List */}
            <div className="hidden md:block p-4 rounded-2xl bg-white space-y-2.5 text-xs">
              <div className="flex items-start gap-2.5">
                <span className="text-[#D94E1F] font-semibold num-tabular shrink-0">01</span>
                <p className="text-[#52525B] leading-relaxed">
                  <strong className="text-[#18181B] font-semibold">六边形全国分位与纯净战力卡</strong> · 解锁全部 6 维细分分位（Top X%）、短板 AI 诊断与无水印成就卡导出。
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="text-[#D94E1F] font-semibold num-tabular shrink-0">02</span>
                <p className="text-[#52525B] leading-relaxed">
                  <strong className="text-[#18181B] font-semibold">个性化每日推课与 AI 全周期私教</strong> · 按近期疲劳与 90 天短板动态排课、GPX 路书地形分析与赛前减量计划。
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="text-[#D94E1F] font-semibold num-tabular shrink-0">03</span>
                <p className="text-[#52525B] leading-relaxed">
                  <strong className="text-[#18181B] font-semibold">AI 灵活营养师 & 随时顺延</strong> · 结合当日骑行千焦动态分析下一顿吃什么；所有套餐单次买断不自动续费，叠加自动顺延天数。
                </p>
              </div>
            </div>
          </div>

          {/* Right Column: Instant WeChat Checkout + Redeem Code Activation */}
          <div className="md:col-span-5 space-y-2.5 sm:space-y-3">
            {/* Step 1: Payment Card */}
            <div
              ref={paySectionRef}
              className={`p-3.5 sm:p-4 rounded-2xl bg-white space-y-2.5 transition-all ${
                skuPulse ? 'ring-1.5 ring-[#D94E1F]' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#D94E1F] text-white text-[11px] font-semibold num-tabular shrink-0">
                    1
                  </span>
                  <span className="text-xs font-semibold text-[#18181B] truncate">
                    微信免登录支付 · {activePlan.shortName}
                  </span>
                </div>
                <span className="text-sm font-bold text-[#D94E1F] num-tabular shrink-0">
                  ¥{activePlan.price}
                </span>
              </div>

              {mbdBuyUrl ? (
                <>
                  {isWechatBrowser ? (
                    <div className="space-y-2">
                      <a
                        href={mbdBuyUrl}
                        onClick={() => handleMbdClick('wechat_inapp')}
                        className="btn-primary flex items-center justify-center gap-1.5 w-full h-11 px-4 rounded-xl font-semibold text-[13px]"
                      >
                        <span>
                          微信一键支付「{activePlan.shortName}」
                          <span className="num-tabular ml-1">¥{activePlan.price}</span>
                        </span>
                        <span aria-hidden="true">→</span>
                      </a>
                      <p className="text-[11px] text-[#71717A] leading-snug">
                        付完自动发放 <span className="font-display text-[#18181B] font-medium">{activePlan.codePrefix}-...</span> 兑换码，粘贴到下方第 2 步秒开 Pro
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* Mobile External Browser: Primary 1-Tap Copy Link + Compact QR Row */}
                      <div className="md:hidden space-y-2">
                        <button
                          type="button"
                          onClick={handleCopyMbdLink}
                          className="btn-primary w-full h-10 px-3.5 rounded-xl text-[13px] font-semibold flex items-center justify-center gap-1.5"
                        >
                          <span>
                            {copiedMbdLink
                              ? '✓ 链接已复制！去微信粘贴点开即付'
                              : `复制「${activePlan.shortName} ¥${activePlan.price}」微信购买链接`}
                          </span>
                        </button>

                        <div className="rounded-xl bg-[#F7F7F5] p-2.5 flex items-center gap-3">
                          {qrData && (
                            <div className="w-[60px] h-[60px] rounded-lg bg-white p-1 shrink-0 flex items-center justify-center">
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
                          )}
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="text-[11px] text-[#52525B] leading-snug">
                              发到微信点开免手机号直接支付，付完复制{' '}
                              <span className="font-display font-semibold text-[#18181B]">
                                {activePlan.codePrefix}-...
                              </span>{' '}
                              兑换码回下方激活
                            </p>
                            {qrData?.pngUrl && (
                              <button
                                type="button"
                                onClick={handleSaveQrImage}
                                className="text-[11px] font-medium text-[#D94E1F] hover:underline"
                              >
                                或保存二维码到相册用微信扫一扫 →
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Desktop External Browser: Prominent Eye-Level QR Code + Secondary Copy/Save */}
                      <div className="hidden md:flex flex-col items-center rounded-xl bg-[#F7F7F5] p-3.5 text-center space-y-2">
                        {qrData && (
                          <div className="w-[132px] h-[132px] rounded-xl bg-white p-1.5 shadow-2xs flex items-center justify-center">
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
                        )}
                        <div className="text-[11px] text-[#52525B] leading-relaxed">
                          手机<strong className="text-[#18181B] font-semibold">微信扫一扫</strong>免验证码支付，付完复制{' '}
                          <span className="font-display font-semibold text-[#18181B]">
                            {activePlan.codePrefix}-...
                          </span>{' '}
                          卡密粘贴至第 2 步
                        </div>
                        <div className="flex items-center justify-center gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={handleCopyMbdLink}
                            className="btn-surface px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white hover:bg-[#EFEFED]"
                          >
                            {copiedMbdLink ? '✓ 微信链接已复制' : '复制微信购买链接'}
                          </button>
                          {qrData?.pngUrl && (
                            <button
                              type="button"
                              onClick={handleSaveQrImage}
                              className="btn-surface px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white hover:bg-[#EFEFED]"
                            >
                              保存二维码
                            </button>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </>
              ) : (
                <div className="rounded-xl bg-[#F7F7F5] p-3 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-[#18181B]">
                      加微信 <span className="num-tabular font-display text-[#D94E1F] select-all">18573242037</span> 领码
                    </div>
                    <div className="text-[11px] text-[#71717A] mt-0.5">
                      所选：{activePlan.name} ¥{activePlan.price}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyWechat}
                    className="btn-primary px-3 py-1.5 rounded-lg text-xs font-medium shrink-0"
                  >
                    {copiedWechat ? '已复制 ✓' : '复制微信号'}
                  </button>
                </div>
              )}
            </div>

            {/* Step 2: Redeem Code Activation */}
            <form
              ref={redeemFormRef}
              onSubmit={handleRedeem}
              className={`p-3.5 sm:p-4 rounded-2xl space-y-2 transition-all ${
                awaitingRedeemHint ? 'bg-[#FFFBF9] ring-1.5 ring-[#D94E1F]/45' : 'bg-white'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={redeemInputId}
                  className="flex items-center gap-1.5 text-xs font-semibold text-[#18181B]"
                >
                  <span
                    className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-semibold num-tabular shrink-0 ${
                      awaitingRedeemHint ? 'bg-[#D94E1F] text-white' : 'bg-[#EFEFED] text-[#18181B]'
                    }`}
                  >
                    2
                  </span>
                  <span>粘贴兑换码，秒开 Pro</span>
                </label>
                <button
                  type="button"
                  onClick={handlePasteFromClipboard}
                  className="text-[11px] text-[#D94E1F] hover:underline font-medium"
                >
                  一键粘贴
                </button>
              </div>

              {awaitingRedeemHint && (
                <p className="text-[11px] text-[#D94E1F] leading-snug bg-[#FFF4F0] px-2.5 py-1.5 rounded-lg">
                  微信付款后在订单页或「面包多」公众号复制{' '}
                  <span className="font-display font-semibold">{activePlan.codePrefix}-XXXX-XXXX</span> 粘贴激活：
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
                  placeholder={`例如 ${activePlan.codePrefix}-XXXX-XXXX`}
                  className="field flex-1 min-w-0 px-3 py-2 rounded-xl text-sm font-display tracking-wider"
                />
                <button
                  type="submit"
                  disabled={busy || !redeemInput.trim()}
                  className="btn-primary px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold disabled:opacity-40 shrink-0"
                >
                  {busy ? '核销中…' : '立即激活'}
                </button>
              </div>

              {msg && (
                <div
                  role="status"
                  className={`p-2.5 rounded-xl text-xs leading-relaxed ${
                    msg.type === 'ok'
                      ? 'bg-[#F0FDF4] text-[#15803D]'
                      : 'bg-[#FEF2F0] text-[#B42318]'
                  }`}
                >
                  {msg.text}
                </div>
              )}
            </form>

            {/* Quiet 1-Line Personal WeChat Fallback */}
            {mbdBuyUrl && (
              <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-[#71717A] px-1">
                <span>
                  遇到问题？加微信{' '}
                  <span className="num-tabular font-display text-[#18181B] font-medium select-all">
                    18573242037
                  </span>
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
                    {copiedNote ? '备注已复制 ✓' : '复制备注'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
