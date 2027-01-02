import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiClient, type MembershipRuntimeConfig } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { useI18n } from '../i18n';
import { encodeQrMatrix, qrMatrixToSvgPath, renderQrPngDataUrl } from '../utils/qrCode';
import {
  isDialogOpenCompat,
  safeCloseDialog,
  safeShowModal,
  useDialogCompatOutsideDismiss,
} from '../utils/dialogCompat';
import type { AthleteProfile } from '../types';

interface ProOrderSummary {
  orderNo: string;
  sku: string;
  channel: string;
  amountYuan: number;
  status: string;
  createdAt: string;
}

interface ProUpgradeDialogProps {
  open: boolean;
  profile: AthleteProfile;
  orders?: ProOrderSummary[];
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
  nameEn: string;
  shortName: string;
  shortNameEn: string;
  price: number;
  promoPrice: number;
  unit: string;
  unitEn: string;
  badge: string;
  badgeEn: string;
  desc: string;
  descEn: string;
}

const PLANS: PlanSpec[] = [
  {
    sku: 'pro_race',
    codePrefix: 'CHR',
    name: 'Pro 7天体验卡',
    nameEn: 'Pro 7-Day Pass',
    shortName: '7天体验卡',
    shortNameEn: '7-Day Pass',
    price: 9.9,
    promoPrice: 8.9,
    unit: '/7天',
    unitEn: '/7 days',
    badge: '7天内升年卡全额抵扣',
    badgeEn: '100% Credit to Annual',
    desc: '7 天内升级年卡全额抵扣本单',
    descEn: '100% credited to Annual within 7d',
  },
  {
    sku: 'pro_month',
    codePrefix: 'CHM',
    name: 'Pro 月卡',
    nameEn: 'Pro Monthly',
    shortName: 'Pro 月卡',
    shortNameEn: 'Monthly',
    price: 19.9,
    promoPrice: 17.9,
    unit: '/月',
    unitEn: '/mo',
    badge: '随用随开',
    badgeEn: 'Flexible',
    desc: '30 天完整 Pro · 不自动续费',
    descEn: '30 days full Pro · No auto-renew',
  },
  {
    sku: 'pro_quarter',
    codePrefix: 'CHQ',
    name: 'Pro 季卡',
    nameEn: 'Pro Quarterly',
    shortName: 'Pro 季卡',
    shortNameEn: 'Quarterly',
    price: 49.9,
    promoPrice: 44.9,
    unit: '/季',
    unitEn: '/qtr',
    badge: '备赛推荐',
    badgeEn: 'Build Block',
    desc: '折 ¥15.0/月 · 覆盖备赛周期',
    descEn: '≈ ¥15.0/mo · Full race build block',
  },
  {
    sku: 'pro_year',
    codePrefix: 'CHY',
    name: 'Pro 年卡',
    nameEn: 'Pro Annual',
    shortName: 'Pro 年卡',
    shortNameEn: 'Annual',
    price: 99,
    promoPrice: 89,
    unit: '/年',
    unitEn: '/yr',
    badge: '最划算',
    badgeEn: 'Best Value',
    desc: '折 ¥7.4/月 · 全年专属私教',
    descEn: '≈ ¥7.4/mo · Year-round Coach',
  },
];

function translatePlanLabelEn(label: string): string {
  const matched = PLANS.find((p) => p.name === label || p.shortName === label);
  if (matched) return matched.nameEn;
  const map: Record<string, string> = {
    'Pro 体验卡': 'Pro Trial Pass',
    '单次备赛卡': 'Single Race Pass',
    'Pro 会员': 'Pro Member',
  };
  return map[label] || label;
}

export function getPlanCodePrefix(sku: PlanSku): PlanCodePrefix {
  return PLANS.find((p) => p.sku === sku)?.codePrefix || 'CHR';
}

export function resolveDefaultProSku(
  membership?: AthleteProfile['membership'] | null,
  trigger?: string
): PlanSku {
  const t = String(trigger || '').toLowerCase();
  if (membership === 'pro_race') {
    return t.includes('quarter') ? 'pro_quarter' : 'pro_year';
  }
  if (membership === 'pro') {
    return 'pro_year';
  }
  if (t === 'plan_apply_4wk' || t === 'week_plan_apply' || t === 'coach_memory_lock') {
    return 'pro_year';
  }
  // Free users on general triggers: low-threshold 7-day trial icebreaker (100% deductible into Annual)
  return 'pro_race';
}

export function computeClientTrialUpgradeCreditYuan(params: {
  membership?: AthleteProfile['membership'] | null;
  proExpiresAt?: string | null;
  orders?: ProOrderSummary[];
  usePromoPrice: boolean;
  nowMs?: number;
}): number {
  const now = params.nowMs ?? Date.now();
  const windowMs = 7 * 86_400_000;
  const list = Array.isArray(params.orders) ? params.orders : [];
  let latestAnnualMs = -Infinity;
  for (const o of list) {
    if (!o || o.status !== 'paid' || o.sku !== 'pro_year') continue;
    const ms = Date.parse(o.createdAt);
    if (Number.isFinite(ms) && ms > latestAnnualMs) latestAnnualMs = ms;
  }
  let bestCredit = 0;
  let bestTrialMs = -Infinity;
  for (const o of list) {
    if (!o || o.status !== 'paid' || o.sku !== 'pro_race') continue;
    const ms = Date.parse(o.createdAt);
    const amt = Number(o.amountYuan);
    if (!Number.isFinite(ms) || !Number.isFinite(amt) || amt <= 0 || amt > 15) continue;
    if (ms <= latestAnnualMs) continue;
    if (now - ms <= windowMs && ms <= now + 60_000 && ms > bestTrialMs) {
      bestTrialMs = ms;
      bestCredit = Math.round(amt * 100) / 100;
    }
  }
  if (bestCredit > 0) return bestCredit;
  if (params.membership === 'pro_race' && params.proExpiresAt) {
    const expMs = Date.parse(params.proExpiresAt);
    if (Number.isFinite(expMs) && expMs > now && expMs > latestAnnualMs) {
      return params.usePromoPrice ? 8.9 : 9.9;
    }
  }
  return 0;
}

function resolveContextualGateHeadline(
  trigger: string | undefined,
  isEn: boolean
): string | null {
  switch (trigger) {
    case 'plan_apply_4wk':
      return isEn
        ? 'Unlock Pro to apply your multi-week training plan to Calendar & sync straight to your head unit'
        : '开通后立即将定制多周提瓦计划写入训练日历，并支持一键同步至码表';
    case 'week_plan_apply':
      return isEn
        ? 'Unlock Pro to write your AI-planned week directly onto your Training Calendar'
        : '开通后立即将私教排好的整周课表一键写入训练日历';
    case 'fueling_timeline_lock':
      return isEn
        ? 'Unlock full minute-by-minute gel & caffeine timing plus unlimited cabinet fueling plans'
        : '开通后立即查看完整分时吃胶与控咖时间轴，并解锁不限次补给配平';
    case 'dashboard_coach_chat_lock':
      return isEn
        ? 'Unlock unlimited daily AI coaching, 1-click calendar adjustments & persistent coach memory'
        : '开通后解锁每日无限次 AI 私教动态调课、一句话记餐与专属长期记忆';
    case 'coach_memory_lock':
      return isEn
        ? 'Keep your personal physiology & schedule notes active on every workout recommendation'
        : '让已沉淀的个人生理指纹与作息记忆在每次排课与补给中持续生效';
    default:
      return null;
  }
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
      price: matched.promoPrice,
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
    price: plan.promoPrice,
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
  orders,
  trigger,
  membershipConfig,
  onClose,
  onProfileUpdated,
}: ProUpgradeDialogProps) {
  const { isEn, pick } = useI18n();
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
  const [copiedSupportWechat, setCopiedSupportWechat] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);
  const [awaitingRedeemHint, setAwaitingRedeemHint] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Live WeChat Pay APIv3 Native QR checkout state (activates automatically once server is configured)
  const wechatPayEnabled = Boolean(membershipConfig?.wechatPayEnabled);
  const usePromoPrice = wechatPayEnabled ? Boolean(membershipConfig?.wechatPayPromoActive) : true;
  const [wxOrder, setWxOrder] = useState<{
    orderNo: string;
    sku: PlanSku;
    label: string;
    amountYuan: number;
    codeUrl: string;
    expiresAt: string;
    status: 'pending' | 'paid' | 'closed' | 'expired';
  } | null>(null);
  const [wxBusy, setWxBusy] = useState(false);
  const [wxChecking, setWxChecking] = useState(false);
  const [wxErr, setWxErr] = useState<string | null>(null);

  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) safeShowModal(dialog);
    else safeCloseDialog(dialog);
  }, [open]);

  useDialogCompatOutsideDismiss(ref, open, onClose);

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
      pressedOutside = isDialogOpenCompat(dialog) && isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isDialogOpenCompat(dialog) && isOutside(e)) {
        safeCloseDialog(dialog);
        if (typeof dialog.close !== 'function') onClose();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, [onClose]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const pending = !isPro ? readPendingProCheckout() : null;
      const initialSku = pending?.sku || resolveDefaultProSku(profile.membership, trigger);
      setSelectedSku(initialSku);
      setAwaitingRedeemHint(Boolean(pending) || trigger === 'pending_redeem_banner');
      setMsg(null);
      setWxErr(null);
      setWxOrder(null);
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
  const trialCreditYuan = useMemo(
    () =>
      computeClientTrialUpgradeCreditYuan({
        membership: profile.membership,
        proExpiresAt: profile.proExpiresAt,
        orders,
        usePromoPrice,
      }),
    [orders, profile.membership, profile.proExpiresAt, usePromoPrice]
  );
  const getEffectiveSkuPrice = useCallback(
    (p: PlanSpec) => {
      const base = usePromoPrice ? p.promoPrice : p.price;
      if (p.sku === 'pro_year' && trialCreditYuan > 0) {
        return Math.max(1, Math.round((base - trialCreditYuan) * 100) / 100);
      }
      return base;
    },
    [trialCreditYuan, usePromoPrice]
  );
  const activePrice = getEffectiveSkuPrice(activePlan);
  const contextualHeadline = resolveContextualGateHeadline(trigger, isEn);

  const wxQrRendered = useMemo(() => {
    if (!wxOrder?.codeUrl) return null;
    try {
      const matrix = encodeQrMatrix(wxOrder.codeUrl);
      return {
        pngUrl: renderQrPngDataUrl(matrix, { scale: 7, quietZone: 3 }),
        svg: qrMatrixToSvgPath(matrix, 2),
      };
    } catch {
      return null;
    }
  }, [wxOrder?.codeUrl]);

  const handleCreateWechatNativeOrder = async (forceNew = false) => {
    if (wxBusy) return;
    setWxBusy(true);
    setWxErr(null);
    setMsg(null);
    analytics.track('pro_wechat_native_start', { sku: selectedSku, price: activePrice });
    try {
      const res = await apiClient.createWechatNativeOrder(selectedSku, forceNew);
      setWxOrder({
        orderNo: res.orderNo,
        sku: res.sku,
        label: res.label,
        amountYuan: res.amountYuan,
        codeUrl: res.codeUrl,
        expiresAt: res.expiresAt,
        status: 'pending',
      });
    } catch (err: any) {
      analytics.track('pro_wechat_native_fail', { reason: analytics.classifyError(err) });
      setWxErr(err?.message || pick('创建微信支付二维码失败，请重试', 'Failed to create WeChat Pay QR code'));
    } finally {
      setWxBusy(false);
    }
  };

  const handlePollWechatOrder = async (orderNo: string, force = false) => {
    if (force) setWxChecking(true);
    try {
      const res = await apiClient.getWechatPayOrderStatus(orderNo, force);
      if (res.status === 'paid' && res.profile) {
        clearPendingProCheckout();
        setWxOrder((prev) => (prev && prev.orderNo === orderNo ? { ...prev, status: 'paid' } : prev));
        onProfileUpdated(res.profile);
        analytics.track('pro_wechat_pay_success', {
          sku: res.order.sku,
          amountYuan: res.order.amountYuan,
          extended: Boolean(res.extended),
        });
        const expText = res.proExpiresAt?.slice(0, 10) || res.profile.proExpiresAt?.slice(0, 10);
        const displayLabel = isEn ? translatePlanLabelEn(res.order.label) : res.order.label;
        setMsg({
          type: 'ok',
          text: res.extended
            ? isEn
              ? `Payment received: extended "${displayLabel}"${expText ? ` through ${expText}` : ''}`
              : `支付成功：已续费「${res.order.label}」${expText ? `，有效期顺延至 ${expText}` : ''}`
            : isEn
              ? `Payment received: "${displayLabel}" active${expText ? ` through ${expText}` : ''}`
              : `支付成功：已自动开通「${res.order.label}」${expText ? `，有效期至 ${expText}` : ''}`,
        });
      } else if (res.status === 'closed' || res.status === 'expired') {
        setWxOrder((prev) =>
          prev && prev.orderNo === orderNo ? { ...prev, status: res.status } : prev
        );
      } else if (force) {
        setWxErr(pick('暂未收到微信付款回执，请稍等几秒再试', 'Payment not confirmed yet. Please retry in a few seconds.'));
      }
    } catch (err: any) {
      if (force) {
        setWxErr(err?.message || pick('查询支付状态失败', 'Failed to check payment status'));
      }
    } finally {
      if (force) setWxChecking(false);
    }
  };

  // Poll pending WeChat Native order every 2.5s while dialog is visible
  useEffect(() => {
    if (!open || !wechatPayEnabled || !wxOrder || wxOrder.status !== 'pending') return;
    let cancelled = false;
    const tick = () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      void handlePollWechatOrder(wxOrder.orderNo, false);
    };
    const timer = window.setInterval(tick, 2500);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [open, wechatPayEnabled, wxOrder?.orderNo, wxOrder?.status]);

  const handleSelectSku = (sku: PlanSku) => {
    analytics.track('pro_sku_select', { sku });
    setSelectedSku(sku);
    setCopiedWechat(false);
    setCopiedNote(false);
    setWxErr(null);
    if (wxOrder && wxOrder.sku !== sku) {
      setWxOrder(null);
    }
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

  const handleCopyWechat = async () => {
    analytics.track('pro_earlybird_contact_copy', {
      channel: 'wechat',
      sku: selectedSku,
      price: activePlan.promoPrice,
    });
    markPendingCheckout();
    try {
      await navigator.clipboard.writeText('dozetozu');
      setCopiedWechat(true);
      window.setTimeout(() => setCopiedWechat(false), 3500);
    } catch {
      setMsg({
        type: 'ok',
        text: pick('微信号：dozetozu', 'WeChat ID: dozetozu'),
      });
    }
  };

  const handleCopySupportWechat = async () => {
    try {
      await navigator.clipboard.writeText('dozetozu');
      setCopiedSupportWechat(true);
      window.setTimeout(() => setCopiedSupportWechat(false), 2500);
    } catch {
      setMsg({
        type: 'ok',
        text: pick('微信号：dozetozu', 'WeChat ID: dozetozu'),
      });
    }
  };

  const handleCopyApplyNote = async () => {
    const note = isEn
      ? `Hi! I'd like to purchase CyclingHub "${activePlan.nameEn}" with the 10% launch discount (¥${activePlan.promoPrice}).`
      : `你好，想按半个月 9 折开通 CyclingHub「${activePlan.name}」(折后 ¥${activePlan.promoPrice})`;
    analytics.track('pro_earlybird_contact_copy', {
      channel: 'wechat_note',
      sku: selectedSku,
      price: activePlan.promoPrice,
    });
    markPendingCheckout();
    try {
      await navigator.clipboard.writeText(note);
      setCopiedNote(true);
      window.setTimeout(() => setCopiedNote(false), 3000);
    } catch {
      setMsg({ type: 'ok', text: note });
    }
  };

  const handleSaveWechatQr = () => {
    analytics.track('pro_earlybird_contact_copy', {
      channel: 'wechat_qr_save',
      sku: selectedSku,
      price: activePlan.promoPrice,
    });
    markPendingCheckout();
    const a = document.createElement('a');
    a.href = '/wechat-qr.jpg';
    a.download = isEn ? 'CyclingHub_WeChat_QR.jpg' : 'CyclingHub_微信购卡二维码.jpg';
    a.click();
  };

  const handlePasteFromClipboard = async () => {
    analytics.track('pro_redeem_paste_click', { selectedSku });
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
      const displayLabel = isEn ? translatePlanLabelEn(res.label) : res.label;
      setMsg({
        type: 'ok',
        text: res.extended
          ? isEn
            ? `Renewed: stacked "${displayLabel}"${expText ? ` — extended through ${expText}` : ''}`
            : `续费成功：已叠加「${res.label}」${expText ? `，有效期顺延至 ${expText}` : ''}`
          : isEn
            ? `Activated: "${displayLabel}"${expText ? ` — valid through ${expText}` : ''}`
            : `兑换成功：已开通「${res.label}」${expText ? `，有效期至 ${expText}` : ''}`,
      });
      setRedeemInput('');
    } catch (err: any) {
      analytics.track('pro_redeem_fail', { reason: analytics.classifyError(err) });
      setMsg({
        type: 'err',
        text: err?.message || pick('兑换失败，请检查兑换码后重试', 'Redemption failed. Please check the code and try again.'),
      });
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
              {pick('CyclingHub 会员', 'CyclingHub Membership')}
            </h1>
            <span className="hidden sm:inline text-xs text-[#71717A]">
              {pick(
                '· 课表库、同步与手动排课永久免费',
                '· Workout library, sync & manual scheduling are free forever'
              )}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={pick('关闭', 'Close')}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] shrink-0"
        >
          ✕
        </button>
      </div>

      <div className="px-4 sm:px-6 py-3.5 sm:py-4 space-y-3 max-h-[calc(90dvh-3.75rem)] overflow-y-auto">
        {isPro && (
          <div className="px-3.5 py-2.5 rounded-xl bg-white flex items-center justify-between gap-3 flex-wrap text-xs">
            <div className="text-[#18181B]">
              {pick('当前身份：', 'Current plan: ')}
              <strong>
                {profile.membership === 'pro'
                  ? pick('Pro 会员', 'Pro Member')
                  : pick('Pro 7天体验卡', 'Pro 7-Day Pass')}
              </strong>
              {profile.proExpiresAt ? (
                <>
                  {pick(' · 有效期至 ', ' · Valid through ')}
                  <span className="num-tabular font-semibold">{profile.proExpiresAt.slice(0, 10)}</span>
                </>
              ) : null}
              <span className="text-[#71717A]">
                {pick('（继续兑换自动顺延）', ' (redeeming another code extends your access)')}
              </span>
            </div>
            {showDevReset && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await apiClient.resetToFree();
                    onProfileUpdated(res.profile);
                    setMsg({
                      type: 'ok',
                      text: pick(
                        '已切回免费体验态（仅本地开发环境可用）',
                        'Switched back to Free preview (local dev only)'
                      ),
                    });
                  } catch (err: any) {
                    setMsg({ type: 'err', text: err?.message || pick('操作失败', 'Action failed') });
                  }
                }}
                className="text-[#71717A] hover:text-[#18181B] underline shrink-0"
              >
                {pick('切回免费态预览', 'Switch to Free preview')}
              </button>
            )}
          </div>
        )}

        {/* Mobile 1-Line Feature Summary Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar md:hidden text-[11px]">
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            {pick('✓ 六维细分分位 & 无水印卡', '✓ 6-Dim Percentiles & Clean Card')}
          </span>
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            {pick('✓ 每日推课 & 全周期私教', '✓ Daily Pick & Coach Plans')}
          </span>
          <span className="px-2.5 py-1 rounded-full bg-white text-[#18181B] font-medium shrink-0">
            {pick('✓ 随餐营养顾问', '✓ Fueling & Nutrition')}
          </span>
        </div>

        {contextualHeadline && (
          <div className="px-3.5 py-2.5 rounded-xl bg-white flex items-center gap-2 text-xs font-medium text-[#18181B]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
            <span>{contextualHeadline}</span>
          </div>
        )}

        {/* 2-Column Desktop / Compact Stack Mobile — 100% Screen-1 Checkout */}
        {usePromoPrice && (
          <div className="px-3.5 py-2 rounded-xl bg-[#FFF4F0] flex items-center justify-between gap-2 flex-wrap text-xs">
            <div className="flex items-center gap-2 text-[#18181B]">
              <span className="px-1.5 py-0.5 rounded bg-[#D94E1F] text-white text-[10px] font-semibold shrink-0">
                {trialCreditYuan > 0
                  ? pick(`体验卡抵扣 -¥${trialCreditYuan}`, `-¥${trialCreditYuan} Trial Credit`)
                  : pick('创世早鸟 9 折', '10% Early Bird')}
              </span>
              <span className="font-medium num-tabular">
                {trialCreditYuan > 0
                  ? isEn
                    ? <>7-Day Pass credit active: <strong className="text-[#D94E1F]">-¥{trialCreditYuan} off Annual Pass</strong></>
                    : <>已生效 7 天体验卡全额抵扣：升级年卡直接立减 <strong className="text-[#D94E1F]">¥{trialCreditYuan}</strong></>
                  : wechatPayEnabled
                    ? isEn
                      ? <>Early-bird promo: <strong className="text-[#D94E1F]">10% off · 7-Day Pass 100% credited to Annual</strong></>
                      : <>创世早鸟 <strong className="text-[#D94E1F]">9 折 · 7 天体验卡升年卡全额抵扣</strong></>
                    : isEn
                      ? <>Launch promo: <strong className="text-[#D94E1F]">10% off all passes</strong></>
                      : <>创世早鸟享 <strong className="text-[#D94E1F]">全场 9 折</strong></>}
              </span>
            </div>
            <span className="text-[11px] text-[#71717A]">
              {pick('单次买断不自动续费', 'One-time, no auto-renew')}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 sm:gap-4 items-start">
          {/* Left Column: 2x2 Plan Selector + Desktop Benefits Summary */}
          <div className="md:col-span-7 space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:gap-2.5">
              {PLANS.map((p) => {
                const active = selectedSku === p.sku;
                const displayPrice = getEffectiveSkuPrice(p);
                const hasAnnualCredit = p.sku === 'pro_year' && trialCreditYuan > 0;
                const badgeText = hasAnnualCredit
                  ? isEn
                    ? `-¥${trialCreditYuan} Applied`
                    : `已抵扣 ¥${trialCreditYuan}`
                  : isEn
                    ? p.badgeEn
                    : p.badge;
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
                    {badgeText && (
                      <span
                        className={`absolute -top-2 right-2.5 px-1.5 py-0.5 text-[10px] font-medium rounded num-tabular ${
                          active ? 'bg-[#D94E1F] text-white' : 'bg-[#EFEFED] text-[#52525B]'
                        }`}
                      >
                        {badgeText}
                      </span>
                    )}
                    <div className="text-xs font-semibold text-[#18181B]">
                      {isEn ? p.nameEn : p.name}
                    </div>
                    <div className="mt-1 sm:mt-1.5 flex items-baseline gap-1 num-tabular flex-wrap">
                      <span className="text-lg sm:text-xl font-bold text-[#D94E1F]">
                        ¥{displayPrice}
                      </span>
                      {(usePromoPrice || hasAnnualCredit) && (
                        <span className="text-[11px] text-[#A1A1AA] line-through">¥{p.price}</span>
                      )}
                      <span className="text-[11px] text-[#A1A1AA]">
                        {isEn ? p.unitEn : p.unit}
                      </span>
                    </div>
                    <div className="mt-0.5 sm:mt-1 text-[11px] text-[#71717A] leading-snug truncate">
                      {isEn ? p.descEn : p.desc}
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
                  {isEn ? (
                    <>
                      <strong className="text-[#18181B] font-semibold">Full 6-Dimension Percentiles & Clean Rider Card</strong> · Unlock every Top X% cohort rank, deep limiter diagnosis, and watermark-free card exports.
                    </>
                  ) : (
                    <>
                      <strong className="text-[#18181B] font-semibold">六边形全国分位与纯净战力卡</strong> · 解锁全部 6 维细分分位（Top X%）、短板深度诊断与无水印成就卡导出。
                    </>
                  )}
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="text-[#D94E1F] font-semibold num-tabular shrink-0">02</span>
                <p className="text-[#52525B] leading-relaxed">
                  {isEn ? (
                    <>
                      <strong className="text-[#18181B] font-semibold">Daily Adaptive Pick & Full-Cycle Coach</strong> · Dynamic workouts based on acute fatigue & 90-day limiters, GPX climb profiling, and race-week taper plans.
                    </>
                  ) : (
                    <>
                      <strong className="text-[#18181B] font-semibold">个性化每日推课与全周期私教</strong> · 按近期疲劳与 90 天短板动态排课、GPX 路书地形分析与赛前减量计划。
                    </>
                  )}
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="text-[#D94E1F] font-semibold num-tabular shrink-0">03</span>
                <p className="text-[#52525B] leading-relaxed">
                  {isEn ? (
                    <>
                      <strong className="text-[#18181B] font-semibold">Flexible Fueling & Stackable Passes</strong> · Next-meal ideas tailored to daily ride kJ. Every pass is one-time with no auto-renew — redeem again anytime to extend.
                    </>
                  ) : (
                    <>
                      <strong className="text-[#18181B] font-semibold">随餐营养顾问 & 随时顺延</strong> · 结合当日骑行千焦动态分析下一顿吃什么；所有套餐单次买断不自动续费，叠加自动顺延天数。
                    </>
                  )}
                </p>
              </div>
            </div>
          </div>

          {/* Right Column: Instant WeChat Checkout + Redeem Code Activation */}
          <div className="md:col-span-5 space-y-2.5 sm:space-y-3">
            {/* Step 1: Payment Card (Live WeChat Pay Native QR when configured, else WeChat Manual QR) */}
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
                    {wechatPayEnabled
                      ? isEn
                        ? `WeChat Pay · ${activePlan.shortNameEn}`
                        : `微信扫码开通 · ${activePlan.shortName}`
                      : isEn
                        ? `Get Pass via WeChat · ${activePlan.shortNameEn}`
                        : `加微信购卡 · ${activePlan.shortName}`}
                  </span>
                </div>
                <div className="flex items-baseline gap-1 num-tabular shrink-0">
                  <span className="text-sm font-bold text-[#D94E1F]">¥{activePrice}</span>
                  {usePromoPrice && (
                    <span className="text-[11px] text-[#A1A1AA] line-through">¥{activePlan.price}</span>
                  )}
                </div>
              </div>

              {wechatPayEnabled ? (
                <div className="rounded-xl bg-[#F7F7F5] p-3 space-y-2.5">
                  {wxOrder && wxOrder.sku === selectedSku && wxOrder.status === 'pending' && wxQrRendered ? (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-3">
                        <div className="w-[128px] h-[128px] shrink-0 rounded-xl bg-white p-1.5 shadow-2xs flex items-center justify-center">
                          {wxQrRendered.pngUrl ? (
                            <img
                              src={wxQrRendered.pngUrl}
                              alt={pick('微信支付收款二维码', 'WeChat Pay QR code')}
                              className="w-full h-full object-contain select-auto"
                            />
                          ) : (
                            <svg
                              viewBox={`0 0 ${wxQrRendered.svg.viewBoxSize} ${wxQrRendered.svg.viewBoxSize}`}
                              className="w-full h-full"
                              shapeRendering="crispEdges"
                            >
                              <rect width="100%" height="100%" fill="#FFFFFF" />
                              <path d={wxQrRendered.svg.pathD} fill="#18181B" />
                            </svg>
                          )}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="text-xs font-semibold text-[#18181B]">
                            {pick('微信扫一扫支付', 'Scan with WeChat Pay')}
                          </div>
                          <div className="text-sm font-bold text-[#07C160] num-tabular">
                            ¥{wxOrder.amountYuan.toFixed(2)}
                          </div>
                          <div className="text-[11px] text-[#71717A] num-tabular truncate">
                            {wxOrder.orderNo}
                          </div>
                          <div className="flex items-center gap-2 pt-0.5 flex-wrap">
                            <button
                              type="button"
                              disabled={wxChecking}
                              onClick={() => handlePollWechatOrder(wxOrder.orderNo, true)}
                              className="text-[11px] font-semibold text-[#07C160] hover:underline disabled:opacity-50"
                            >
                              {wxChecking
                                ? pick('查询中…', 'Checking…')
                                : pick('我已完成支付', 'I have paid')}
                            </button>
                            <span className="text-[#D4D4D8]">·</span>
                            <button
                              type="button"
                              disabled={wxBusy}
                              onClick={() => handleCreateWechatNativeOrder(true)}
                              className="text-[11px] font-medium text-[#52525B] hover:text-[#18181B] hover:underline"
                            >
                              {pick('刷新二维码', 'Refresh QR')}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : wxOrder && wxOrder.sku === selectedSku && wxOrder.status === 'paid' ? (
                    <div className="p-2.5 rounded-lg bg-[#F0FDF4] text-[#15803D] text-xs font-medium">
                      {pick('✓ 已完成微信支付，Pro 权益已自动生效', '✓ Payment confirmed — Pro access is now active')}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {(wxOrder?.status === 'expired' || wxOrder?.status === 'closed') && (
                        <div className="text-[11px] text-[#B42318]">
                          {pick('上一笔收款码已过期，请重新生成', 'Previous QR expired. Generate a new one.')}
                        </div>
                      )}
                      <button
                        type="button"
                        disabled={wxBusy}
                        onClick={() => handleCreateWechatNativeOrder(false)}
                        className="w-full h-10 px-4 rounded-xl bg-[#07C160] hover:bg-[#06AD56] text-white text-xs sm:text-[13px] font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                      >
                        <span>
                          {wxBusy
                            ? pick('正在生成微信收款码…', 'Creating WeChat Pay QR…')
                            : isEn
                              ? `Pay with WeChat · ${activePlan.shortNameEn} ¥${activePrice}`
                              : `微信扫码支付 · ${activePlan.shortName} ¥${activePrice}`}
                        </span>
                      </button>
                    </div>
                  )}

                  {wxErr && (
                    <div role="alert" className="p-2 rounded-lg bg-[#FEF2F0] text-[#B42318] text-[11px]">
                      {wxErr}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl bg-[#F7F7F5] p-3 space-y-2.5">
                  <div className="flex items-center gap-3">
                    <div className="w-[104px] sm:w-[116px] shrink-0 rounded-xl bg-white p-1.5 shadow-2xs">
                      <img
                        src="/wechat-qr.jpg"
                        alt={pick('加微信购买 CyclingHub Pro 二维码', 'WeChat QR code to purchase CyclingHub Pro')}
                        onContextMenu={() => {
                          analytics.track('pro_earlybird_contact_copy', {
                            channel: 'wechat_qr_longpress',
                            sku: selectedSku,
                            price: activePlan.promoPrice,
                          });
                          markPendingCheckout();
                        }}
                        className="w-full h-auto rounded-lg object-contain select-auto"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="text-xs font-semibold text-[#18181B]">
                        {pick('微信扫码 / 长按识别添加', 'Scan or save QR in WeChat')}
                      </div>
                      <div className="text-[11px] text-[#52525B] leading-snug">
                        {isEn ? (
                          <>
                            <strong className="text-[#D94E1F]">10% off</strong> launch promo · receive your{' '}
                            <span className="font-display font-semibold text-[#18181B]">
                              {activePlan.codePrefix}-...
                            </span>{' '}
                            code instantly
                          </>
                        ) : (
                          <>
                            半个月内享 <strong className="text-[#D94E1F]">9 折</strong>，付后秒发{' '}
                            <span className="font-display font-semibold text-[#18181B]">
                              {activePlan.codePrefix}-...
                            </span>{' '}
                            兑换码
                          </>
                        )}
                      </div>
                      <div className="text-[11px] text-[#71717A] num-tabular">
                        {pick('微信号：', 'WeChat ID: ')}
                        <span className="font-display font-semibold text-[#18181B] select-all">
                          dozetozu
                        </span>
                      </div>
                      <div className="flex items-center gap-2 pt-0.5 flex-wrap">
                        <button
                          type="button"
                          onClick={handleSaveWechatQr}
                          className="text-[11px] font-medium text-[#D94E1F] hover:underline"
                        >
                          {pick('保存二维码', 'Save QR')}
                        </button>
                        <span className="text-[#D4D4D8]">·</span>
                        <button
                          type="button"
                          onClick={handleCopyApplyNote}
                          className="text-[11px] font-medium text-[#52525B] hover:text-[#18181B] hover:underline"
                        >
                          {copiedNote
                            ? pick('备注已复制 ✓', 'Note copied ✓')
                            : pick('复制购卡备注', 'Copy order note')}
                        </button>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleCopyWechat}
                    className="btn-primary w-full h-9.5 px-4 rounded-xl text-xs sm:text-[13px] font-semibold flex items-center justify-center gap-1.5"
                  >
                    <span>
                      {copiedWechat
                        ? pick(
                            '✓ 微信号已复制，打开微信添加好友',
                            '✓ WeChat ID copied — add us in WeChat'
                          )
                        : isEn
                          ? `Copy WeChat ID · ${activePlan.shortNameEn} ¥${activePlan.promoPrice}`
                          : `复制微信号 · 9 折买「${activePlan.shortName} ¥${activePlan.promoPrice}」`}
                    </span>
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
                  {!wechatPayEnabled && (
                    <span
                      className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-semibold num-tabular shrink-0 ${
                        awaitingRedeemHint ? 'bg-[#D94E1F] text-white' : 'bg-[#EFEFED] text-[#18181B]'
                      }`}
                    >
                      2
                    </span>
                  )}
                  <span>
                    {wechatPayEnabled
                      ? pick('兑换码激活', 'Redeem Code')
                      : pick('粘贴兑换码，秒开 Pro', 'Redeem code to activate Pro')}
                  </span>
                </label>
                <button
                  type="button"
                  onClick={handlePasteFromClipboard}
                  className="text-[11px] text-[#D94E1F] hover:underline font-medium"
                >
                  {pick('一键粘贴', 'Paste')}
                </button>
              </div>

              {awaitingRedeemHint && (
                <p className="text-[11px] text-[#D94E1F] leading-snug bg-[#FFF4F0] px-2.5 py-1.5 rounded-lg">
                  {isEn ? (
                    <>
                      Once you receive your{' '}
                      <span className="font-display font-semibold">{activePlan.codePrefix}-XXXX-XXXX</span>{' '}
                      code on WeChat, tap Paste or drop it here to activate immediately:
                    </>
                  ) : (
                    <>
                      微信收到{' '}
                      <span className="font-display font-semibold">{activePlan.codePrefix}-XXXX-XXXX</span>{' '}
                      兑换码后，直接点右上角「一键粘贴」或粘贴至此秒开 Pro：
                    </>
                  )}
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
                  placeholder={pick(
                    `例如 ${activePlan.codePrefix}-XXXX-XXXX`,
                    `e.g. ${activePlan.codePrefix}-XXXX-XXXX`
                  )}
                  className="field flex-1 min-w-0 px-3 py-2 rounded-xl text-sm font-display tracking-wider"
                />
                <button
                  type="submit"
                  disabled={busy || !redeemInput.trim()}
                  className="btn-primary px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold disabled:opacity-40 shrink-0"
                >
                  {busy ? pick('核销中…', 'Activating…') : pick('立即激活', 'Activate')}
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

            {wechatPayEnabled && (
              <div className="flex items-center justify-between px-1 pt-0.5 text-[11px] text-[#71717A]">
                <span>
                  {pick('微信：', 'WeChat: ')}
                  <span className="font-display font-semibold text-[#18181B] select-all">dozetozu</span>
                </span>
                <button
                  type="button"
                  onClick={handleCopySupportWechat}
                  className="font-medium text-[#52525B] hover:text-[#18181B] hover:underline"
                >
                  {copiedSupportWechat ? pick('已复制 ✓', 'Copied ✓') : pick('复制微信号', 'Copy')}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
