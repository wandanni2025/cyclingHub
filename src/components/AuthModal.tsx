import { useEffect, useRef, useState } from 'react';
import {
  apiClient,
  type AuthUserInfo,
  type ClientAppState,
  type ServerHealth,
} from '../services/apiClient';
import { analytics } from '../services/analytics';
import { ConnectWithStravaButton } from './StravaBrand';

interface AuthModalProps {
  open: boolean;
  oauthConfig?: ServerHealth['oauth'];
  onClose: () => void;
  onAuthenticated: (user: AuthUserInfo, state: ClientAppState) => void;
}

const ICU_STATE_KEY = 'intervals_icu_oauth_state';
const OAUTH_RETURN_KEY = 'chub_oauth_return_to';

export function AuthModal({ open, oauthConfig, onClose, onAuthenticated }: AuthModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [emailMode, setEmailMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');

  // Optional Intervals.icu API Key sign-in box
  const [showIcuKeyForm, setShowIcuKeyForm] = useState(false);
  const [icuApiKey, setIcuApiKey] = useState('');
  const [icuAthleteId, setIcuAthleteId] = useState('');

  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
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

  const icuClientId = oauthConfig?.icuClientId || (import.meta as any).env?.VITE_INTERVALS_ICU_CLIENT_ID || '';
  const stravaClientId = oauthConfig?.stravaClientId || (import.meta as any).env?.VITE_STRAVA_CLIENT_ID || '';

  const handleIcuOAuthLogin = () => {
    setError(null);
    analytics.trackImmediate('auth_click_icu', { surface: 'auth_modal', configured: Boolean(icuClientId) });
    if (!icuClientId) {
      setShowIcuKeyForm(true);
      setError('当前环境未配置 Intervals.icu OAuth Client ID，可直接用下方 API Key 一键登录');
      return;
    }
    const state = crypto.randomUUID();
    sessionStorage.setItem(ICU_STATE_KEY, state);
    localStorage.setItem(ICU_STATE_KEY, state);
    sessionStorage.setItem(OAUTH_RETURN_KEY, '/');
    localStorage.setItem(OAUTH_RETURN_KEY, '/');

    const redirectUri = `${window.location.origin}/oauth/callback`;
    const params = new URLSearchParams({
      client_id: icuClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'SETTINGS:WRITE,ACTIVITY:READ,CALENDAR:WRITE,WELLNESS:READ',
      state,
    });
    window.location.href = `https://intervals.icu/oauth/authorize?${params.toString()}`;
  };

  const handleStravaOAuthLogin = () => {
    setError(null);
    analytics.trackImmediate('auth_click_strava', { surface: 'auth_modal', configured: Boolean(stravaClientId) });
    if (!stravaClientId) {
      setError('当前环境未配置 STRAVA_CLIENT_ID，请使用 Intervals.icu 或邮箱登录');
      return;
    }
    sessionStorage.setItem(OAUTH_RETURN_KEY, '/');
    localStorage.setItem(OAUTH_RETURN_KEY, '/');
    const redirectUri = `${window.location.origin}/oauth/strava/callback`;
    const params = new URLSearchParams({
      client_id: stravaClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      approval_prompt: 'auto',
      scope: 'profile:read_all,activity:read_all,activity:write',
    });
    window.location.href = `https://www.strava.com/oauth/authorize?${params.toString()}`;
  };

  const handleIcuKeyLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!icuApiKey.trim()) return;
    setError(null);
    analytics.track('auth_click_icu_key', { surface: 'auth_modal', action: 'submit' });
    setBusy(true);
    setBusyLabel('正在验证 Intervals.icu 身份…');
    try {
      const res = await apiClient.loginWithIcuKey(icuApiKey.trim(), icuAthleteId.trim() || undefined);
      setIcuApiKey('');
      onAuthenticated(res.user, res.state);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  const handleLocalDevLogin = async () => {
    setError(null);
    setBusy(true);
    setBusyLabel('正在一键登录并同步近 1 年真实数据…');
    try {
      const res = await apiClient.loginWithLocalDev();
      onAuthenticated(res.user, res.state);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    analytics.track('auth_email_submit', { mode: emailMode });
    setBusy(true);
    setBusyLabel(emailMode === 'register' ? '正在创建账号…' : '正在登录…');
    try {
      const res =
        emailMode === 'register'
          ? await apiClient.register({
              account: email.trim(),
              password,
              nickname: nickname.trim() || undefined,
            })
          : await apiClient.login({
              account: email.trim(),
              password,
            });
      onAuthenticated(res.user, res.state);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && !busy) onClose();
      }}
      className="m-auto w-full max-w-md rounded-2xl bg-white border border-[#E5E4DF] p-0 text-[#111214] shadow-2xl"
    >
      <div className="p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-editorial text-xl font-bold text-[#111214]">登录 CyclingHub</h2>
            <p className="text-xs text-[#8C9099] mt-1">
              一键授权自动读取邮箱、FTP 与近 1 年骑行数据，或使用邮箱密码登录
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="关闭"
            className="w-7 h-7 rounded-lg text-[#8C9099] hover:text-[#111214] hover:bg-[#F6F6F3] flex items-center justify-center text-base disabled:opacity-40"
          >
            ×
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-[#FEF2F0] border border-[#F5C2B3] text-xs text-[#B42318]">
            {error}
          </div>
        )}

        {busy && busyLabel && (
          <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] flex items-center gap-2">
            <span className="inline-block w-3.5 h-3.5 border-2 border-[#D0CEC7] border-t-[#111214] rounded-full animate-spin shrink-0" />
            <span>{busyLabel}</span>
          </div>
        )}

        {/* Primary: 1-Click Cycling Platform Login */}
        <div className="space-y-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={handleIcuOAuthLogin}
            className="w-full px-4 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium flex items-center justify-between transition-colors disabled:opacity-50"
          >
            <span>使用 Intervals.icu 一键登录</span>
            <span className="text-[10px] opacity-75">自动同步邮箱 · Garmin/高驰/Wahoo</span>
          </button>

          <ConnectWithStravaButton
            fullWidth
            disabled={busy}
            onClick={handleStravaOAuthLogin}
          />

          <p className="text-[11px] text-[#8C9099] leading-relaxed px-0.5">
            提示：Strava 官方扩容审核排队中，如遇授权人数上限，请优先使用上方{' '}
            <span className="text-[#5E626B] font-medium">Intervals.icu</span> 一键登录（无人数上限，支持 Garmin / 高驰 / Wahoo / Zwift）。
          </p>

          <div className="flex items-center justify-between pt-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                if (!showIcuKeyForm) {
                  analytics.track('auth_click_icu_key', { surface: 'auth_modal', action: 'toggle' });
                }
                setShowIcuKeyForm((v) => !v);
              }}
              className="text-[#5E626B] hover:text-[#111214] underline underline-offset-2"
            >
              {showIcuKeyForm ? '收起 Intervals.icu API Key 登录' : '用 Intervals.icu API Key 登录'}
            </button>
            {oauthConfig?.localDevCredentialsAvailable && (
              <button
                type="button"
                disabled={busy}
                onClick={handleLocalDevLogin}
                className="text-[#D94E1F] hover:underline font-medium disabled:opacity-50"
              >
                本机凭据一键登录 →
              </button>
            )}
          </div>

          {showIcuKeyForm && (
            <form
              onSubmit={handleIcuKeyLogin}
              className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2 text-xs"
            >
              <input
                type="password"
                required
                value={icuApiKey}
                onChange={(e) => setIcuApiKey(e.target.value)}
                placeholder="输入 Intervals.icu 个人 API Key"
                className="w-full px-3 py-2 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={icuAthleteId}
                  onChange={(e) => setIcuAthleteId(e.target.value)}
                  placeholder="Athlete ID（选填，如 i78108）"
                  className="flex-1 px-3 py-2 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
                />
                <button
                  type="submit"
                  disabled={busy || !icuApiKey.trim()}
                  className="px-3.5 py-2 rounded-lg bg-[#111214] text-white font-medium shrink-0 disabled:opacity-50"
                >
                  验证登录
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Divider */}
        <div className="relative flex items-center">
          <div className="flex-1 border-t border-[#E5E4DF]" />
          <span className="px-3 text-[11px] text-[#8C9099]">或使用邮箱账号</span>
          <div className="flex-1 border-t border-[#E5E4DF]" />
        </div>

        {/* Secondary: Email + Password Login / Register */}
        <form onSubmit={handleEmailSubmit} className="space-y-3 text-xs">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[#5E626B] font-medium">
              {emailMode === 'login' ? '邮箱 + 密码登录' : '注册新邮箱账号'}
            </span>
            <button
              type="button"
              onClick={() => {
                setEmailMode(emailMode === 'login' ? 'register' : 'login');
                setError(null);
              }}
              className="text-[#D94E1F] font-medium hover:underline"
            >
              {emailMode === 'login' ? '没有账号？去注册' : '已有账号？去登录'}
            </button>
          </div>

          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="输入邮箱地址（如 rider@example.com）"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          />

          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入密码（至少 6 位）"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          />

          {emailMode === 'register' && (
            <input
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="骑友昵称（选填）"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
            />
          )}

          <button
            type="submit"
            disabled={busy || !email.trim() || password.length < 6}
            className="w-full py-2.5 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#D0CEC7] text-[#111214] font-semibold transition-colors disabled:opacity-45"
          >
            {emailMode === 'register' ? '邮箱注册并登录' : '邮箱登录'}
          </button>
        </form>

        <div className="pt-2 border-t border-[#F1F0EB] text-[11px] text-[#8C9099] leading-relaxed">
          通过 Intervals.icu 读取到的邮箱会自动与同邮箱账号合并，支持随时用一键登录或邮箱密码进入同一训练空间。
        </div>
      </div>
    </dialog>
  );
}
