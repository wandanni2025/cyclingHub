import { useEffect, useRef, useState } from 'react';
import { apiClient, type AuthUserInfo, type ClientAppState } from '../services/apiClient';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (user: AuthUserInfo, state: ClientAppState) => void;
}

export function AuthModal({ open, onClose, onAuthenticated }: AuthModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'sms' | 'password'>('sms');
  const [pwMode, setPwMode] = useState<'login' | 'register'>('login');

  // SMS state
  const [phone, setPhone] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);

  // Password state
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      setError(null);
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    if (countdown <= 0) return;
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  const handleSendSms = async () => {
    setError(null);
    setDevCodeHint(null);
    setBusy(true);
    try {
      const res = await apiClient.sendSmsCode(phone);
      setCountdown(30);
      if (res.devCode) setDevCodeHint(res.devCode);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSmsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await apiClient.loginWithSms({ phone, code: smsCode });
      onAuthenticated(res.user, res.state);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res =
        pwMode === 'register'
          ? await apiClient.register({ account, password, nickname: nickname.trim() || undefined })
          : await apiClient.login({ account, password });
      onAuthenticated(res.user, res.state);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="m-auto w-full max-w-md rounded-2xl bg-white border border-[#E5E4DF] p-0 text-[#111214] shadow-2xl"
    >
      <div className="p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-editorial text-xl font-bold text-[#111214]">登录 CyclingHub</h2>
            <p className="text-xs text-[#8C9099] mt-1">
              保存你的功率档案、平台同步数据、六边形能力图与备赛计划
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="w-7 h-7 rounded-lg text-[#8C9099] hover:text-[#111214] hover:bg-[#F6F6F3] flex items-center justify-center text-base"
          >
            ×
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-2 p-1 rounded-xl bg-[#F6F6F3] border border-[#E5E4DF] text-xs">
          <button
            type="button"
            onClick={() => {
              setTab('sms');
              setError(null);
            }}
            className={`py-2 rounded-lg font-medium transition-colors ${
              tab === 'sms' ? 'bg-white text-[#111214] shadow-xs' : 'text-[#5E626B]'
            }`}
          >
            手机验证码登录
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('password');
              setError(null);
            }}
            className={`py-2 rounded-lg font-medium transition-colors ${
              tab === 'password' ? 'bg-white text-[#111214] shadow-xs' : 'text-[#5E626B]'
            }`}
          >
            密码登录 / 注册
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-[#FEF2F0] border border-[#F5C2B3] text-xs text-[#B42318]">
            {error}
          </div>
        )}

        {tab === 'sms' ? (
          <form onSubmit={handleSmsSubmit} className="space-y-3.5 text-xs">
            <div>
              <label className="block text-[#5E626B] mb-1">中国大陆手机号</label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="例如 13800138000"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
              />
            </div>

            <div>
              <label className="block text-[#5E626B] mb-1">短信验证码</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={smsCode}
                  onChange={(e) => setSmsCode(e.target.value)}
                  placeholder="6 位数字验证码"
                  className="flex-1 px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                />
                <button
                  type="button"
                  disabled={busy || countdown > 0 || !phone.trim()}
                  onClick={handleSendSms}
                  className="px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] font-medium shrink-0 disabled:opacity-45"
                >
                  {countdown > 0 ? `${countdown}s 后重发` : '获取验证码'}
                </button>
              </div>
            </div>

            {devCodeHint && (
              <div className="p-2.5 rounded-xl bg-[#FAF9F6] border border-[#D0CEC7] flex items-center justify-between text-[11px] text-[#5E626B]">
                <span>
                  本地测试验证码：<strong className="text-[#111214] num-tabular">{devCodeHint}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setSmsCode(devCodeHint)}
                  className="text-[#D94E1F] font-medium hover:underline"
                >
                  一键填入
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !phone.trim() || !smsCode.trim()}
              className="w-full py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white font-medium text-xs transition-colors disabled:opacity-50"
            >
              {busy ? '登录中…' : '登录 / 未注册自动创建账号'}
            </button>
          </form>
        ) : (
          <form onSubmit={handlePasswordSubmit} className="space-y-3.5 text-xs">
            <div className="flex items-center justify-between text-[11px] text-[#8C9099]">
              <span>{pwMode === 'login' ? '使用已有手机号或邮箱登录' : '创建新骑友账号'}</span>
              <button
                type="button"
                onClick={() => {
                  setPwMode(pwMode === 'login' ? 'register' : 'login');
                  setError(null);
                }}
                className="text-[#D94E1F] font-medium hover:underline"
              >
                {pwMode === 'login' ? '没有账号？去注册' : '已有账号？去登录'}
              </button>
            </div>

            <div>
              <label className="block text-[#5E626B] mb-1">手机号或邮箱</label>
              <input
                type="text"
                required
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="手机号或 email@example.com"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
              />
            </div>

            <div>
              <label className="block text-[#5E626B] mb-1">密码</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 6 位密码"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
              />
            </div>

            {pwMode === 'register' && (
              <div>
                <label className="block text-[#5E626B] mb-1">骑友昵称（选填）</label>
                <input
                  type="text"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="例如 Tozuki（连接 ICU / Strava 后也可自动同步）"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !account.trim() || password.length < 6}
              className="w-full py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white font-medium text-xs transition-colors disabled:opacity-50"
            >
              {busy ? '处理中…' : pwMode === 'register' ? '注册并登录' : '登录'}
            </button>
          </form>
        )}

        <div className="pt-3 border-t border-[#F1F0EB] text-[11px] text-[#8C9099] leading-relaxed">
          不登录也能免费浏览全部 1,392 节功率课表与自定义编辑；登录后你的同步凭据、骑行记录与备赛计划将严格按账号独立加密隔离。
        </div>
      </div>
    </dialog>
  );
}
