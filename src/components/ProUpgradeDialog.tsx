import { useEffect, useId, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import type { AthleteProfile } from '../types';

interface ProUpgradeDialogProps {
  open: boolean;
  profile: AthleteProfile;
  onClose: () => void;
  onProfileUpdated: (p: AthleteProfile) => void;
}

const PLANS = [
  { sku: 'pro_race' as const, name: '单场赛事备赛包', price: 39, unit: '/场 (90天)', badge: '赛前尝鲜', desc: '1 场完整周期备赛计划 + 六边形全国对比' },
  { sku: 'pro_month' as const, name: 'Pro 月卡', price: 29, unit: '/月', badge: '', desc: '不自动续费 · 随用随开' },
  { sku: 'pro_quarter' as const, name: 'Pro 季卡', price: 69, unit: '/季', badge: '省 21%', desc: '折合 ¥23/月 · 覆盖完整备赛周期' },
  { sku: 'pro_year' as const, name: 'Pro 年卡', price: 199, unit: '/年', badge: '最划算', desc: '折合 ¥16.6/月 · 全年 AI 私教 + 无水印晒图' },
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
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiClient.domesticPay(selectedSku, channel, true);
      onProfileUpdated(res.profile);
      setMsg({ type: 'ok', text: `✅ ${res.message}` });
    } catch (e: any) {
      setMsg({ type: 'err', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async () => {
    if (!redeemInput.trim()) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiClient.redeemCode(redeemInput.trim());
      onProfileUpdated(res.profile);
      setMsg({ type: 'ok', text: `✅ 兑换成功：已开通「${res.label}」` });
      setRedeemInput('');
    } catch (e: any) {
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
      className="m-auto w-[min(94vw,44rem)] rounded-2xl border border-amber-500/30 bg-gray-900 p-0 text-gray-100 shadow-2xl"
    >
      <div className="px-6 pt-5 pb-4 border-b border-gray-800 flex items-center justify-between">
        <div>
          <h1 id={titleId} className="text-lg font-bold text-white flex items-center gap-2">
            <span className="px-2 py-0.5 text-xs rounded bg-amber-500/20 text-amber-300 border border-amber-500/40">PRO</span>
            CyclingHub AI 教练会员（国内直连已备案）
          </h1>
          <p className="text-xs text-gray-400 mt-1">
            课表库 / 多平台连接 / Riduck 式 Strava 回写永久免费；Pro 解锁两大核心付费引擎
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-400 hover:text-white hover:bg-gray-800"
        >
          ✕
        </button>
      </div>

      <div className="px-6 py-5 space-y-5 max-h-[75vh] overflow-y-auto">
        {isPro && (
          <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-700/40 flex items-center justify-between text-xs">
            <span className="text-emerald-300">
              当前已是 <strong>{profile.membership === 'pro' ? 'Pro 会员' : '单场备赛包'}</strong>
              {profile.proExpiresAt ? `（有效期至 ${profile.proExpiresAt.slice(0, 10)}）` : ''}
            </span>
            <button
              type="button"
              onClick={async () => {
                const res = await apiClient.resetToFree();
                onProfileUpdated(res.profile);
                setMsg({ type: 'ok', text: '已切换回免费版体验态（便于对比预览锁）' });
              }}
              className="text-gray-400 hover:text-white underline"
            >
              切回免费态预览
            </button>
          </div>
        )}

        {/* Pro Core Benefits */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-gray-800/60 border border-gray-700/60">
            <div className="font-semibold text-cyan-300 mb-1">① 六边形能力图 + 全国骑友比较</div>
            <p className="text-gray-400 leading-relaxed">
              完整 6 维连续窗 CP 雷达、骑手类型与第一短板诊断、按性别/体重/年龄/省市百分位排行、小红书/微信/Strava 高清晒图卡片。
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-gray-800/60 border border-gray-700/60">
            <div className="font-semibold text-emerald-300 mb-1">② AI 制定比赛计划 + 营养 + 动态调课</div>
            <p className="text-gray-400 leading-relaxed">
              Capacity→Specificity→Simulation→Taper 全周期计划、联动 1,396 节课表与石门山专项、周末硬团练替换不叠加、≥3h 按实做功 kJ 营养并一键下发 ICU。
            </p>
          </div>
        </div>

        {/* SKU Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {PLANS.map((p) => {
            const active = selectedSku === p.sku;
            return (
              <button
                key={p.sku}
                type="button"
                onClick={() => setSelectedSku(p.sku)}
                className={`text-left p-3 rounded-xl border transition-all relative ${
                  active
                    ? 'bg-amber-500/10 border-amber-400 ring-1 ring-amber-400/50'
                    : 'bg-gray-800/50 border-gray-700 hover:border-gray-500'
                }`}
              >
                {p.badge && (
                  <span className="absolute -top-2 right-2 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-500 text-gray-950">
                    {p.badge}
                  </span>
                )}
                <div className="text-xs font-semibold text-white">{p.name}</div>
                <div className="mt-1.5 flex items-baseline gap-0.5">
                  <span className="text-xl font-bold text-amber-300">¥{p.price}</span>
                  <span className="text-[10px] text-gray-400">{p.unit}</span>
                </div>
                <div className="mt-1 text-[11px] text-gray-400 leading-snug">{p.desc}</div>
              </button>
            );
          })}
        </div>

        {/* Domestic Payment Channel */}
        <div className="p-4 rounded-xl bg-gray-800/40 border border-gray-700/60 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-xs font-medium text-gray-300">国内原生支付渠道（已备案主体直连）</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setChannel('wechat_native')}
                className={`px-3 py-1.5 rounded-lg text-xs border ${
                  channel === 'wechat_native'
                    ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                    : 'bg-gray-800 border-gray-700 text-gray-400'
                }`}
              >
                微信支付
              </button>
              <button
                type="button"
                onClick={() => setChannel('alipay_f2f')}
                className={`px-3 py-1.5 rounded-lg text-xs border ${
                  channel === 'alipay_f2f'
                    ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                    : 'bg-gray-800 border-gray-700 text-gray-400'
                }`}
              >
                支付宝当面付
              </button>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handlePay}
            className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-gray-950 font-semibold text-sm transition-colors disabled:opacity-50"
          >
            {busy ? '正在开通...' : `立即使用${channel === 'wechat_native' ? '微信支付' : '支付宝'}开通（本地开发态一键体验）`}
          </button>
        </div>

        {/* Redeem code */}
        <div className="pt-2 border-t border-gray-800 space-y-2">
          <label className="block text-xs text-gray-400">
            兑换码激活（开发测试码：<code className="text-cyan-300">CYCLINGPRO2026</code> / <code className="text-cyan-300">VIP7DAYS</code>）
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={redeemInput}
              onChange={(e) => setRedeemInput(e.target.value)}
              placeholder="输入 Pro 兑换码"
              className="flex-1 px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-cyan-500"
            />
            <button
              type="button"
              disabled={busy || !redeemInput.trim()}
              onClick={handleRedeem}
              className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-sm text-white disabled:opacity-50"
            >
              兑换
            </button>
          </div>
        </div>

        {msg && (
          <div
            className={`p-3 rounded-lg text-xs ${
              msg.type === 'ok'
                ? 'bg-emerald-950/60 border border-emerald-700/50 text-emerald-200'
                : 'bg-red-950/60 border border-red-700/50 text-red-200'
            }`}
          >
            {msg.text}
          </div>
        )}
      </div>
    </dialog>
  );
}
