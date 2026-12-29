import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { apiClient, type MembershipRuntimeConfig } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type { AthleteProfile } from '../types';

interface ProUpgradeDialogProps {
  open: boolean;
  profile: AthleteProfile;
  membershipConfig?: MembershipRuntimeConfig;
  onClose: () => void;
  onProfileUpdated: (p: AthleteProfile) => void;
}

type PlanSku = 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year';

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
    name: '单次备赛包',
    price: 9.9,
    unit: '/7天',
    badge: '赛前冲刺',
    desc: '7 天完整 Pro · 适合单场赛前冲刺',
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
  membershipConfig,
  onClose,
  onProfileUpdated,
}: ProUpgradeDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const redeemInputId = useId();
  const [selectedSku, setSelectedSku] = useState<PlanSku>('pro_year');
  const [redeemInput, setRedeemInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedWechat, setCopiedWechat] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const activePlan = PLANS.find((p) => p.sku === selectedSku) || PLANS[3];
  const directMbdUrl = membershipConfig?.mbdUrls?.[selectedSku] || '';
  const fallbackStoreUrl = membershipConfig?.mbdStoreUrl || '';
  const mbdBuyUrl = directMbdUrl || fallbackStoreUrl;

  const handleMbdClick = () => {
    analytics.track('pro_mbd_buy_click', {
      sku: selectedSku,
      price: activePlan.price,
      hasDirectUrl: Boolean(directMbdUrl),
      targetType: directMbdUrl ? 'sku' : 'store',
    });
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
      className="m-auto w-[min(94vw,44rem)] rounded-2xl border border-[#E5E4DF] bg-[#FFFFFF] p-0 text-[#111214] shadow-2xl"
    >
      <div className="px-6 pt-5 pb-4 border-b border-[#E5E4DF] flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-[#111214] text-white tracking-wide">
              PRO
            </span>
            <h1 id={titleId} className="text-lg font-semibold font-editorial text-[#111214] tracking-tight">
              CyclingHub AI 教练会员
            </h1>
          </div>
          <p className="text-xs text-[#5E626B] mt-1 leading-relaxed">
            课表库、多平台连接、自定义食物记录与 Strava 摘要回写永久免费；Pro 解锁六边形全国对比、AI 周期备赛与 AI 灵活营养师
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#8C9099] hover:text-[#111214] hover:bg-[#F6F6F3] shrink-0"
        >
          ✕
        </button>
      </div>

      <div className="px-6 py-5 space-y-5 max-h-[78vh] overflow-y-auto bg-[#F6F6F3]/40">
        {isPro && (
          <div className="p-3.5 rounded-xl bg-white border border-[#E5E4DF] flex items-center justify-between gap-3 flex-wrap text-xs">
            <div className="text-[#111214] leading-relaxed">
              当前身份：<strong>{profile.membership === 'pro' ? 'Pro 会员' : '单次备赛包'}</strong>
              {profile.proExpiresAt ? (
                <>
                  {' · 有效期至 '}
                  <span className="num-tabular font-semibold">{profile.proExpiresAt.slice(0, 10)}</span>
                </>
              ) : null}
              <span className="text-[#5E626B]">（继续兑换将自动顺延叠加天数）</span>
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
                className="text-[#5E626B] hover:text-[#111214] underline shrink-0"
              >
                切回免费态预览
              </button>
            )}
          </div>
        )}

        {/* Mobile 1-Line Feature Summary Pills + Desktop 3-Card Detail */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:hidden text-[11px]">
          <span className="px-2.5 py-1 rounded-full bg-white border border-[#E5E4DF] text-[#111214] font-medium shrink-0">
            ✓ 六维细分分位 + 无水印海报
          </span>
          <span className="px-2.5 py-1 rounded-full bg-white border border-[#E5E4DF] text-[#111214] font-medium shrink-0">
            ✓ AI 全周期备赛
          </span>
          <span className="px-2.5 py-1 rounded-full bg-white border border-[#E5E4DF] text-[#111214] font-medium shrink-0">
            ✓ AI 灵活营养师
          </span>
        </div>

        <div className="hidden sm:grid sm:grid-cols-3 gap-3 text-xs">
          <div className="p-4 rounded-xl bg-white border border-[#E5E4DF]">
            <div className="font-semibold text-[#111214] mb-1">01 · 六边形能力图</div>
            <p className="text-[#5E626B] leading-relaxed">
              解锁全部 6 维细分全国分位（Top X%）、第一短板 AI 诊断与纯净无水印成就卡。
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-[#E5E4DF]">
            <div className="font-semibold text-[#111214] mb-1">02 · AI 周期备赛计划</div>
            <p className="text-[#5E626B] leading-relaxed">
              4 阶段备赛周期、联动 950+ 节精选功率课表、周末高强度团练自动替换不叠加。
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-[#E5E4DF]">
            <div className="font-semibold text-[#111214] mb-1">03 · AI 灵活营养师</div>
            <p className="text-[#5E626B] leading-relaxed">
              结合骑行消耗与减脂/备赛目标动态分析下一顿吃什么，支持自由问答与复杂餐食拆解。
            </p>
          </div>
        </div>

        {/* Plan Selector */}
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
                className={`text-left p-3.5 rounded-xl border transition-all relative ${
                  active
                    ? 'bg-white border-[#D94E1F] ring-1 ring-[#D94E1F] shadow-xs'
                    : 'bg-white/75 border-[#E5E4DF] hover:border-[#D0CEC7] hover:bg-white'
                }`}
              >
                {p.badge && (
                  <span
                    className={`absolute -top-2 right-2.5 px-1.5 py-0.5 text-[10px] font-medium rounded ${
                      active ? 'bg-[#D94E1F] text-white' : 'bg-[#111214] text-white'
                    }`}
                  >
                    {p.badge}
                  </span>
                )}
                <div className="text-xs font-semibold text-[#111214]">{p.name}</div>
                <div className="mt-2 flex items-baseline gap-0.5">
                  <span className="text-xl font-bold text-[#111214] num-tabular">¥{p.price}</span>
                  <span className="text-[11px] text-[#8C9099]">{p.unit}</span>
                </div>
                <div className="mt-1.5 text-[11px] text-[#5E626B] leading-snug">{p.desc}</div>
              </button>
            );
          })}
        </div>

        {/* Step 1: Buy on Mianbaoduo (mbd.pub) */}
        <div className="p-4 rounded-xl bg-white border border-[#E5E4DF] space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#111214] text-white text-[11px] font-semibold num-tabular">
                1
              </span>
              <span className="text-xs font-semibold text-[#111214]">
                前往面包多（mbd.pub）购买一次性兑换码
              </span>
            </div>
            <span className="text-[11px] text-[#8C9099]">支持微信 / 支付宝 · 自动发码</span>
          </div>

          {mbdBuyUrl ? (
            <a
              href={mbdBuyUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleMbdClick}
              className="flex items-center justify-center gap-1.5 w-full py-2.5 px-4 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white font-medium text-sm transition-colors"
            >
              <span>
                前往面包多购买「{activePlan.name}」
                <span className="num-tabular ml-1">¥{activePlan.price}</span>
              </span>
              <span aria-hidden="true">↗</span>
            </a>
          ) : (
            <div className="rounded-xl border border-[#E5E4DF] bg-[#F6F6F3] px-3.5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div className="text-xs text-[#5E626B] leading-relaxed">
                <div className="font-semibold text-[#111214]">
                  自动发卡通道审核中 · 加微信{' '}
                  <span className="num-tabular font-display text-[#D94E1F] select-all">18573242037</span> 领早鸟码
                </div>
                <div className="mt-0.5 text-[11px]">
                  当前所选：「{activePlan.name}」<span className="num-tabular font-medium text-[#111214]">¥{activePlan.price}</span>，领码后在下方第 2 步秒开 Pro
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleCopyWechat}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center px-3 py-2 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-xs font-semibold text-white transition-colors"
                >
                  {copiedWechat ? '微信号已复制 ✓' : '复制微信号'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyApplyNote}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center px-2.5 py-2 rounded-lg bg-white hover:bg-[#111214] hover:text-white border border-[#D0CEC7] text-xs font-medium text-[#111214] transition-colors"
                >
                  {copiedNote ? '备注已复制 ✓' : '复制套餐备注'}
                </button>
              </div>
            </div>
          )}

          <p className="text-[11px] text-[#5E626B] leading-relaxed">
            付款成功后页面会立即弹出专属一次性兑换码（格式如 <span className="font-display text-[#111214]">CHY-XXXX-XXXX</span>），复制后粘贴至第 2 步即可秒开；一码一用，不支持自动续费。
          </p>
        </div>

        {/* Step 2: Redeem code activation */}
        <form
          onSubmit={handleRedeem}
          className="p-4 rounded-xl bg-white border border-[#E5E4DF] space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label htmlFor={redeemInputId} className="flex items-center gap-2 text-xs font-semibold text-[#111214]">
              <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#111214] text-white text-[11px] font-semibold num-tabular">
                2
              </span>
              <span>粘贴兑换码，秒开 / 顺延 Pro</span>
            </label>
            <span className="text-[11px] text-[#8C9099]">自动忽略大小写与多余空格</span>
          </div>
          <div className="flex gap-2">
            <input
              id={redeemInputId}
              type="text"
              value={redeemInput}
              onChange={(e) => setRedeemInput(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="例如 CHY-XXXX-XXXX"
              className="flex-1 min-w-0 px-3.5 py-2.5 rounded-lg bg-[#F6F6F3] border border-[#E5E4DF] text-sm font-display tracking-wider text-[#111214] placeholder-[#8C9099] focus:outline-none focus:bg-white focus:border-[#111214]"
            />
            <button
              type="submit"
              disabled={busy || !redeemInput.trim()}
              className="px-5 py-2.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-sm text-white font-medium disabled:opacity-40 shrink-0 transition-colors"
            >
              {busy ? '核销中…' : '立即激活'}
            </button>
          </div>
        </form>

        {msg && (
          <div
            role="status"
            className={`p-3.5 rounded-xl text-xs border leading-relaxed ${
              msg.type === 'ok'
                ? 'bg-white border-[#D0CEC7] text-[#111214]'
                : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
            }`}
          >
            {msg.text}
          </div>
        )}
      </div>
    </dialog>
  );
}
