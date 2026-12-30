import { useEffect, useRef, useState } from 'react';
import {
  apiClient,
  type AuthUserInfo,
  type ClientAppState,
  type ServerHealth,
} from '../services/apiClient';
import { analytics } from '../services/analytics';
import { ConnectWithStravaButton } from './StravaBrand';
import { useI18n } from '../i18n';

interface AuthModalProps {
  open: boolean;
  oauthConfig?: ServerHealth['oauth'];
  onClose: () => void;
  onAuthenticated: (user: AuthUserInfo, state: ClientAppState) => void;
}

const ICU_STATE_KEY = 'intervals_icu_oauth_state';
const OAUTH_RETURN_KEY = 'chub_oauth_return_to';

export function AuthModal({ open, oauthConfig, onClose, onAuthenticated }: AuthModalProps) {
  const { pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const [emailMode, setEmailMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');

  // Optional Intervals.icu API Key sign-in box
  const [showIcuKeyForm, setShowIcuKeyForm] = useState(false);
  const [showStravaCapGuide, setShowStravaCapGuide] = useState(false);
  const [icuApiKey, setIcuApiKey] = useState('');
  const [icuAthleteId, setIcuAthleteId] = useState('');

  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<
    'ACCOUNT_NOT_FOUND' | 'OAUTH_ONLY_ACCOUNT' | 'ACCOUNT_ALREADY_EXISTS' | null
  >(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      setError(null);
      setErrorCode(null);
      setShowStravaCapGuide(false);
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  const icuClientId = oauthConfig?.icuClientId || (import.meta as any).env?.VITE_INTERVALS_ICU_CLIENT_ID || '';
  const stravaClientId = oauthConfig?.stravaClientId || (import.meta as any).env?.VITE_STRAVA_CLIENT_ID || '';
  const isStravaAtCapacity = Boolean(oauthConfig?.stravaAtCapacity);

  const handleIcuOAuthLogin = () => {
    setError(null);
    analytics.trackImmediate('auth_click_icu', { surface: 'auth_modal', configured: Boolean(icuClientId) });
    if (!icuClientId) {
      setShowIcuKeyForm(true);
      setError(
        pick(
          '当前环境未配置 Intervals.icu OAuth Client ID，可直接用下方 API Key 一键登录',
          'Intervals.icu OAuth Client ID is not configured in this environment. You can sign in directly with your API Key below.'
        )
      );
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

  const handleStravaOAuthLogin = async () => {
    setError(null);
    let atCapacity = isStravaAtCapacity;
    let resolvedClientId = stravaClientId;
    if (oauthConfig === undefined) {
      const liveHealth = await apiClient.getHealth().catch(() => null);
      if (liveHealth?.oauth) {
        atCapacity = Boolean(liveHealth.oauth.stravaAtCapacity);
        resolvedClientId = resolvedClientId || liveHealth.oauth.stravaClientId || '';
      }
    }
    if (atCapacity) {
      analytics.track('strava_capacity_intercept', {
        surface: 'auth_modal',
        limit: oauthConfig?.stravaAthleteLimit ?? 10,
      });
      setShowStravaCapGuide(true);
      return;
    }
    analytics.trackImmediate('auth_click_strava', { surface: 'auth_modal', configured: Boolean(resolvedClientId) });
    if (!resolvedClientId) {
      setError(
        pick(
          '当前环境未配置 STRAVA_CLIENT_ID，请使用 Intervals.icu 或邮箱登录',
          'STRAVA_CLIENT_ID is not configured in this environment. Please sign in with Intervals.icu or email.'
        )
      );
      return;
    }
    sessionStorage.setItem(OAUTH_RETURN_KEY, '/');
    localStorage.setItem(OAUTH_RETURN_KEY, '/');
    const redirectUri = `${window.location.origin}/oauth/strava/callback`;
    const params = new URLSearchParams({
      client_id: resolvedClientId,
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
    setBusyLabel(pick('正在验证 Intervals.icu 身份…', 'Verifying Intervals.icu credentials…'));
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
    setBusyLabel(
      pick(
        '正在一键登录并同步近 1 年真实数据…',
        'Signing in and syncing your past year of rides…'
      )
    );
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

  const runQuickCreateWithEnteredCredentials = async () => {
    const cleanEmail = email.trim();
    if (!cleanEmail || busy) return;
    setError(null);
    setErrorCode(null);
    setEmailMode('register');
    if (password.length < 6) {
      window.setTimeout(() => passwordInputRef.current?.focus(), 40);
      return;
    }
    analytics.track('auth_email_quick_register', { trigger: 'login_not_found' });
    setBusy(true);
    setBusyLabel(pick('正在用已填邮箱密码创建账号…', 'Creating account with your email & password…'));
    try {
      const res = await apiClient.register({
        account: cleanEmail,
        password,
        nickname: nickname.trim() || undefined,
      });
      onAuthenticated(res.user, res.state);
      onClose();
    } catch (err: any) {
      const rawCode = String(err?.code || '');
      if (rawCode === 'OAUTH_ONLY_ACCOUNT' || rawCode === 'ACCOUNT_ALREADY_EXISTS') {
        setErrorCode(rawCode);
      }
      setError(err.message);
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setErrorCode(null);
    analytics.track('auth_email_submit', { mode: emailMode });
    setBusy(true);
    setBusyLabel(
      emailMode === 'register'
        ? pick('正在创建账号…', 'Creating account…')
        : pick('正在登录…', 'Signing in…')
    );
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
      const rawCode = String(err?.code || '');
      if (
        rawCode === 'ACCOUNT_NOT_FOUND' ||
        /尚未注册|not registered/i.test(String(err?.message || ''))
      ) {
        setErrorCode('ACCOUNT_NOT_FOUND');
      } else if (rawCode === 'OAUTH_ONLY_ACCOUNT') {
        setErrorCode('OAUTH_ONLY_ACCOUNT');
      } else if (
        rawCode === 'ACCOUNT_ALREADY_EXISTS' ||
        /已注册|already registered/i.test(String(err?.message || ''))
      ) {
        setErrorCode('ACCOUNT_ALREADY_EXISTS');
      }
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
      className="m-auto w-[calc(100%-24px)] max-w-md rounded-[22px] bg-white border-0 p-0 text-[#18181B] shadow-2xl"
    >
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-editorial text-xl font-bold text-[#18181B]">
            {pick('登录 CyclingHub', 'Sign in to CyclingHub')}
          </h2>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={pick('关闭', 'Close')}
            className="w-7 h-7 rounded-lg text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] flex items-center justify-center text-base disabled:opacity-40"
          >
            ×
          </button>
        </div>

        {error && (
          <div
            role="status"
            className={`p-3.5 rounded-2xl text-xs space-y-2.5 ${
              errorCode === 'ACCOUNT_NOT_FOUND' || errorCode === 'ACCOUNT_ALREADY_EXISTS' || errorCode === 'OAUTH_ONLY_ACCOUNT'
                ? 'bg-[#FFF8F5] ring-1 ring-[#F3DFD6] text-[#18181B]'
                : 'bg-[#FEF2F0] text-[#B42318]'
            }`}
          >
            <div className="leading-relaxed">
              {errorCode === 'ACCOUNT_NOT_FOUND'
                ? pick(
                    `「${email.trim()}」尚未注册账号，无需重填，可直接用刚输入的邮箱和密码创建并登录：`,
                    `"${email.trim()}" isn't registered yet — create your account in one tap using the email & password you just entered:`
                  )
                : error}
            </div>

            {errorCode === 'ACCOUNT_NOT_FOUND' && (
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={busy}
                  onClick={runQuickCreateWithEnteredCredentials}
                  className="btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
                >
                  {password.length >= 6
                    ? pick('一键用该邮箱密码创建账号并登录 →', 'Create account & Sign in now →')
                    : pick('切换到创建账号（已保留邮箱） →', 'Switch to Sign up (keep email) →')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEmailMode('register');
                    setError(null);
                    setErrorCode(null);
                  }}
                  className="btn-surface px-3 py-2 rounded-xl text-xs font-medium bg-white"
                >
                  {pick('先填昵称再注册', 'Add nickname first')}
                </button>
              </div>
            )}

            {errorCode === 'OAUTH_ONLY_ACCOUNT' && (
              <button
                type="button"
                disabled={busy}
                onClick={handleIcuOAuthLogin}
                className="btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
              >
                {pick('一键使用 Intervals.icu 登录 →', 'Continue with Intervals.icu →')}
              </button>
            )}

            {errorCode === 'ACCOUNT_ALREADY_EXISTS' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEmailMode('login');
                  setError(null);
                  setErrorCode(null);
                  window.setTimeout(() => passwordInputRef.current?.focus(), 40);
                }}
                className="btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
              >
                {pick('切换到登录（已保留邮箱） →', 'Switch to Sign in (keep email) →')}
              </button>
            )}
          </div>
        )}

        {busy && busyLabel && (
          <div className="p-3 rounded-xl bg-[#F7F7F5] text-xs text-[#18181B] flex items-center gap-2">
            <span className="inline-block w-3.5 h-3.5 border-2 border-[#D4D4D8] border-t-[#18181B] rounded-full animate-spin shrink-0" />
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
            <span className="inline-flex items-center gap-2.5 text-[#18181B]">
              <img
                src="/brand/devices/intervals.png"
                alt="Intervals.icu"
                className="w-5 h-5 rounded-[5px] object-cover shrink-0"
              />
              <span>{pick('Intervals.icu 一键登录', 'Continue with Intervals.icu')}</span>
            </span>
            <span className="text-[10px] font-medium text-[#71717A]">
              {pick('推荐 · Garmin/高驰/Wahoo', 'Recommended · Garmin / COROS / Wahoo')}
            </span>
          </button>

          <ConnectWithStravaButton
            fullWidth
            disabled={busy}
            onClick={handleStravaOAuthLogin}
          />

          {showStravaCapGuide ? (
            <div
              role="status"
              className="p-3.5 rounded-2xl bg-[#FFF8F5] ring-1 ring-[#F3DFD6] space-y-2.5 text-xs text-left"
            >
              <div className="font-semibold text-[#18181B] flex items-center justify-between gap-2">
                <span>
                  {pick(
                    'Strava 首批 10/10 直连名额已满（官方扩容审核中）',
                    'Strava initial 10/10 slots are full (quota review pending)'
                  )}
                </span>
                <button
                  type="button"
                  aria-label={pick('收起说明', 'Dismiss notice')}
                  onClick={() => setShowStravaCapGuide(false)}
                  className="text-[#A1A1AA] hover:text-[#18181B]"
                >
                  ✕
                </button>
              </div>
              <p className="text-[#52525B] leading-relaxed">
                {pick('Strava 官方对新上线应用默认锁死 ', 'Strava caps newly launched apps at ')}
                <strong>{pick('10 人', '10 athletes')}</strong>
                {pick(
                  ' 授权上限，我们已提交官方扩容申请等待批复（现阶段直接跳转会被 Strava 报错拦截）。无需等待，推荐用以下任一方式直接同步全部骑行：',
                  ' while our quota expansion is under review (direct sign-in is currently blocked by Strava). No need to wait — sync all your rides right away via either option below:'
                )}
              </p>
              <div className="flex flex-col gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={handleIcuOAuthLogin}
                  className="btn-primary w-full py-2 px-3 rounded-xl text-xs font-semibold"
                >
                  {pick(
                    '① 改用 Intervals.icu 一键登录（免费 · 无人数上限）',
                    '1. Continue with Intervals.icu (Free · No slot cap)'
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('strava_capacity_fallback_click', {
                      surface: 'auth_modal',
                      action: 'email_register_fit',
                    });
                    setEmailMode('register');
                    setShowStravaCapGuide(false);
                    window.setTimeout(() => {
                      emailInputRef.current?.focus();
                    }, 60);
                  }}
                  className="btn-surface w-full py-2 px-3 rounded-xl text-xs font-medium bg-white"
                >
                  {pick(
                    '② 邮箱 5 秒注册 → 批量拖入码表 .FIT 或 Strava 导出 .ZIP',
                    '2. Quick email signup → Drop .FIT files or Strava .ZIP export'
                  )}
                </button>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-[#71717A] text-center">
              {isStravaAtCapacity
                ? pick(
                    'Strava 首批 10/10 名额已满（官方扩容审核中）· 请用 Intervals.icu 或下方邮箱登录传 .FIT/.ZIP',
                    'Strava initial 10/10 slots are full (quota review pending) · Use Intervals.icu or email + .FIT/.ZIP below'
                  )
                : pick(
                    'Strava 扩容审核中，如遇满额请用上方 Intervals.icu 登录',
                    'Strava quota review in progress — use Intervals.icu above if slots are full'
                  )}
            </p>
          )}

          <div className="flex items-center justify-between pt-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                if (!showIcuKeyForm) {
                  analytics.track('auth_click_icu_key', { surface: 'auth_modal', action: 'toggle' });
                }
                setShowIcuKeyForm((v) => !v);
              }}
              className="text-[#71717A] hover:text-[#18181B] underline underline-offset-2"
            >
              {showIcuKeyForm
                ? pick('收起 Intervals.icu API Key 登录', 'Hide Intervals.icu API Key sign-in')
                : pick('用 Intervals.icu API Key 登录', 'Sign in with Intervals.icu API Key')}
            </button>
            {oauthConfig?.localDevCredentialsAvailable && (
              <button
                type="button"
                disabled={busy}
                onClick={handleLocalDevLogin}
                className="text-[#D94E1F] hover:underline font-medium disabled:opacity-50"
              >
                {pick('本机凭据一键登录 →', 'Local dev credentials sign-in →')}
              </button>
            )}
          </div>

          {showIcuKeyForm && (
            <form
              onSubmit={handleIcuKeyLogin}
              className="p-3 rounded-xl bg-[#F7F7F5] space-y-2 text-xs"
            >
              <input
                type="password"
                required
                value={icuApiKey}
                onChange={(e) => setIcuApiKey(e.target.value)}
                placeholder={pick('输入 Intervals.icu 个人 API Key', 'Intervals.icu personal API Key')}
                className="w-full px-3 py-2 rounded-lg bg-white text-[#18181B] placeholder-[#A1A1AA] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={icuAthleteId}
                  onChange={(e) => setIcuAthleteId(e.target.value)}
                  placeholder={pick('Athlete ID（选填，如 i78108）', 'Athlete ID (optional, e.g. i78108)')}
                  className="flex-1 px-3 py-2 rounded-lg bg-white text-[#18181B] placeholder-[#A1A1AA] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                />
                <button
                  type="submit"
                  disabled={busy || !icuApiKey.trim()}
                  className="btn-primary px-3.5 py-2 rounded-lg font-medium shrink-0 disabled:opacity-50"
                >
                  {pick('验证登录', 'Verify & Sign In')}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Divider */}
        <div className="relative flex items-center">
          <div className="flex-1 border-t border-[#F2F2EE]" />
          <span className="px-3 text-[11px] text-[#A1A1AA]">
            {pick('或使用邮箱账号', 'or continue with email')}
          </span>
          <div className="flex-1 border-t border-[#F2F2EE]" />
        </div>

        {/* Secondary: Email + Password Login / Register */}
        <form onSubmit={handleEmailSubmit} className="space-y-3 text-xs">
          <div className="flex items-center justify-between text-[11px]">
            <div className="segmented-track inline-flex p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setEmailMode('login');
                  setError(null);
                  setErrorCode(null);
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] transition-all ${
                  emailMode === 'login' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                {pick('邮箱登录', 'Sign in')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEmailMode('register');
                  setError(null);
                  setErrorCode(null);
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] transition-all ${
                  emailMode === 'register' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                {pick('注册新账号', 'Create account')}
              </button>
            </div>
            <span className="text-[#A1A1AA]">
              {emailMode === 'login'
                ? pick('未注册也可一键转创建', 'Auto-creates if new')
                : pick('免验证码 · 5 秒开通', 'No code needed · 5s')}
            </span>
          </div>

          <input
            ref={emailInputRef}
            type="email"
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (errorCode) {
                setError(null);
                setErrorCode(null);
              }
            }}
            placeholder={pick('输入邮箱地址（如 rider@example.com）', 'Email address (e.g. rider@example.com)')}
            className="field w-full px-3.5 py-2.5 rounded-xl"
          />

          <input
            ref={passwordInputRef}
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={pick('输入密码（至少 6 位）', 'Password (min. 6 characters)')}
            className="field w-full px-3.5 py-2.5 rounded-xl"
          />

          {emailMode === 'register' && (
            <input
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder={pick('骑友昵称（选填）', 'Display name (optional)')}
              className="field w-full px-3.5 py-2.5 rounded-xl"
            />
          )}

          <button
            type="submit"
            disabled={busy || !email.trim() || password.length < 6}
            className="btn-surface w-full py-2.5 rounded-xl font-semibold disabled:opacity-45"
          >
            {emailMode === 'register'
              ? pick('注册并登录', 'Create account & Sign in')
              : pick('邮箱登录', 'Sign in with email')}
          </button>
        </form>
      </div>
    </dialog>
  );
}
