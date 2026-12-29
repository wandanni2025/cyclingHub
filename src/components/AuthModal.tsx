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
      className="m-auto w-[calc(100%-24px)] max-w-md rounded-2xl bg-white border border-[#E5E4DF] p-0 text-[#111214] shadow-2xl"
    >
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-editorial text-xl font-bold text-[#111214]">登录 CyclingHub</h2>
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
            className="btn-surface w-full h-12 px-4 rounded-xl text-xs font-semibold flex items-center justify-between disabled:opacity-50"
          >
            <span className="inline-flex items-center gap-2.5 text-[#111214]">
              <img
                src="/brand/devices/intervals.png"
                alt="Intervals.icu"
                className="w-5 h-5 rounded-[5px] object-cover ring-1 ring-black/10 shrink-0"
              />
              <span>Intervals.icu 一键登录</span>
            </span>
            <span className="text-[10px] font-medium text-[#5E626B]">推荐 · Garmin/高驰/Wahoo</span>
          </button>

          <ConnectWithStravaButton
            fullWidth
            disabled={busy}
            onClick={handleStravaOAuthLogin}
          />

          <p className="text-[11px] text-[#8C9099] text-center">
            Strava 扩容审核中，如遇满额请用上方 Intervals.icu 登录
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
                  className="btn-primary px-3.5 py-2 rounded-lg font-semibold shrink-0 disabled:opacity-50"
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
            {emailMode === 'register' ? '注册并登录' : '邮箱登录'}
          </button>
        </form>
      </div>
    </dialog>
  );
}
