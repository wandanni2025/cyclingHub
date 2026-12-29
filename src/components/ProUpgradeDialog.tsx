import { useEffect, useId, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type { AthleteProfile } from '../types';

interface ProUpgradeDialogProps {
  open: boolean;
  profile: AthleteProfile;
  onClose: () => void;
  onProfileUpdated: (p: AthleteProfile) => void;
}

const PLANS = [
  { sku: 'pro_race' as const, name: '单场赛事包', price: 9.9, unit: '/场', badge: '能量胶价', desc: '单场完整备赛计划 + 六边形全国对比' },
  { sku: 'pro_month' as const, name: 'Pro 月卡', price: 9.9, unit: '/月', badge: '', desc: '不自动续费 · 随用随开' },
  { sku: 'pro_quarter' as const, name: 'Pro 季卡', price: 25, unit: '/季', badge: '省 16%', desc: '折合 ¥8.3/月 · 覆盖完整备赛期' },
  { sku: 'pro_year' as const, name: 'Pro 年卡', price: 68, unit: '/年', badge: '最划算', desc: '折合 ¥5.7/月 · 全年 AI 私教' },
];

export function ProUpgradeDialog({ open, profile, onClose, onProfileUpdated }: ProUpgradeDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [selectedSku, setSelectedSku] = useState<'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year'>('pro_year');
  const [channel, setChannel] = useState<'wechat_native' | 'alipay_f2f'>('wechat_native');
  const [redeemInput, setRedeemInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const handlePay = async () => {
    analytics.track('pro_pay_click', { sku: selectedSku, channel });
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiClient.domesticPay(selectedSku, channel, true);
      onProfileUpdated(res.profile);
      setMsg({ type: 'ok', text: res.message });
    } catch (e: any) {
      setMsg({ type: 'err', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async () => {
    const clean = redeemInput.trim();
    if (!clean) return;
    analytics.track('pro_redeem_submit', { codeLen: clean.length });
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiClient.redeemCode(clean);
      analytics.track('pro_redeem_success', { label: res.label });
      onProfileUpdated(res.profile);
      setMsg({ type: 'ok', text: `兑换成功：已开通「${res.label}」` });
      setRedeemInput('');
    } catch (e: any) {
      analytics.track('pro_redeem_fail', { reason: analytics.classifyError(e) });
      setMsg({ type: 'err', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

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
      className="m-auto w-[min(94vw,42rem)] rounded-2xl border border-[#E5E4DF] bg-white p-0 text-[#111214] shadow-2xl"
    >
      <div className="px-6 pt-5 pb-4 border-b border-[#E5E4DF] flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-[#111214] text-white tracking-wide">
              PRO
            </span>
            <h1 id={titleId} className="text-lg font-semibold text-[#111214] tracking-tight">
              CyclingHub AI 教练会员
            </h1>
          </div>
          <p className="text-xs text-[#5E626B] mt-1">
            课表库、多平台连接、自定义食物记录与 Riduck 式 Strava 回写永久免费；Pro 解锁六边形全国对比、AI 备赛与 AI 营养师
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#8C9099] hover:text-[#111214] hover:bg-[#F6F6F3]"
        >
          ✕
        </button>
      </div>

      <div className="px-6 py-5 space-y-5 max-h-[75vh] overflow-y-auto">
        {isPro && (
          <div className="p-3.5 rounded-xl bg-[#F6F6F3] border border-[#E5E4DF] flex items-center justify-between text-xs">
            <span className="text-[#111214]">
              当前身份：<strong>{profile.membership === 'pro' ? 'Pro 会员' : '单场备赛包'}</strong>
              {profile.proExpiresAt ? ` · 有效期至 ${profile.proExpiresAt.slice(0, 10)}` : ''}
            </span>
            <button
              type="button"
              onClick={async () => {
                const res = await apiClient.resetToFree();
                onProfileUpdated(res.profile);
                setMsg({ type: 'ok', text: '已切回免费体验态（可重新查看免费预览锁）' });
              }}
              className="text-[#5E626B] hover:text-[#111214] underline"
            >
              切回免费态预览
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
            <div className="font-semibold text-[#111214] mb-1">01 · 六边形能力图</div>
            <p className="text-[#5E626B] leading-relaxed">
              完整 6 维连续窗 CP 雷达、全国同组对比、第一短板诊断与高清无水印晒图卡。
            </p>
          </div>
          <div className="p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
            <div className="font-semibold text-[#111214] mb-1">02 · AI 周期备赛计划</div>
            <p className="text-[#5E626B] leading-relaxed">
              4 阶段备赛周期、联动 950+ 节精选功率课表、周末高强度团练自动替换不叠加。
            </p>
          </div>
          <div className="p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
            <div className="font-semibold text-[#111214] mb-1">03 · AI 灵活营养师</div>
            <p className="text-[#5E626B] leading-relaxed">
              结合骑行消耗与减脂/备赛目标动态分析下一顿吃什么，支持自由问答与复杂餐食 AI 拆解。
            </p>
          </div>
        </div>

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
                    ? 'bg-white border-[#D94E1F] ring-1 ring-[#D94E1F]'
                    : 'bg-[#FAF9F6] border-[#E5E4DF] hover:border-[#B8B6AE]'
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

        <div className="p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-3">
          <div className="flex items-center justify-end flex-wrap gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setChannel('wechat_native')}
                className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                  channel === 'wechat_native'
                    ? 'bg-[#111214] border-[#111214] text-white font-medium'
                    : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#B8B6AE]'
                }`}
              >
                微信支付
              </button>
              <button
                type="button"
                onClick={() => setChannel('alipay_f2f')}
                className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                  channel === 'alipay_f2f'
                    ? 'bg-[#111214] border-[#111214] text-white font-medium'
                    : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#B8B6AE]'
                }`}
              >
                支付宝支付
              </button>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handlePay}
            className="w-full py-2.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white font-medium text-sm transition-colors disabled:opacity-50"
          >
            {busy ? '正在处理...' : `立即使用${channel === 'wechat_native' ? '微信支付' : '支付宝'}开通（本地验证态）`}
          </button>
        </div>

        <div className="pt-3 border-t border-[#E5E4DF] space-y-2">
          <label className="block text-xs text-[#5E626B]">兑换码激活</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={redeemInput}
              onChange={(e) => setRedeemInput(e.target.value)}
              placeholder="输入 Pro 兑换码"
              className="flex-1 px-3.5 py-2 rounded-lg bg-white border border-[#E5E4DF] text-sm text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214]"
            />
            <button
              type="button"
              disabled={busy || !redeemInput.trim()}
              onClick={handleRedeem}
              className="px-4 py-2 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-sm text-white font-medium disabled:opacity-40"
            >
              兑换
            </button>
          </div>
        </div>

        {msg && (
          <div
            className={`p-3 rounded-lg text-xs border ${
              msg.type === 'ok'
                ? 'bg-[#F6F6F3] border-[#D0CEC7] text-[#111214]'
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
