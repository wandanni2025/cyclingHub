import { useEffect, useRef, useState } from 'react';
import {
  apiClient,
  type AuthUserInfo,
  type ClientAppState,
  type ServerHealth,
} from '../services/apiClient';
import { analytics } from '../services/analytics';
import INTERVALS_BRAND_ICON_SRC from '../assets/brand/devices/intervals.png';
import { ConnectWithStravaButton } from './StravaBrand';
import { useI18n } from '../i18n';
import {
  isDialogOpenCompat,
  safeCloseDialog,
  safeRandomUUID,
  safeShowModal,
  useDialogCompatOutsideDismiss,
} from '../utils/dialogCompat';

interface AuthModalProps {
  open: boolean;
  oauthConfig?: ServerHealth['oauth'];
  onClose: () => void;
  onAuthenticated: (user: AuthUserInfo, state: ClientAppState) => void;
}

const ICU_STATE_KEY = 'intervals_icu_oauth_state';
const OAUTH_RETURN_KEY = 'chub_oauth_return_to';

export function AuthModal({ open, oauthConfig, onClose, onAuthenticated }: AuthModalProps) {
  const { isEn, pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const nicknameInputRef = useRef<HTMLInputElement>(null);
  const recoveryCardRef = useRef<HTMLDivElement>(null);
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
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<
    'ACCOUNT_NOT_FOUND' | 'OAUTH_ONLY_ACCOUNT' | 'ACCOUNT_ALREADY_EXISTS' | 'WRONG_PASSWORD' | null
  >(null);
  const [errorOAuthProvider, setErrorOAuthProvider] = useState<'icu' | 'strava' | 'both' | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!isDialogOpenCompat(el)) {
        setOauthError(null);
        setError(null);
        setErrorCode(null);
        setErrorOAuthProvider(null);
        setShowStravaCapGuide(false);
        safeShowModal(el);
      }
    } else {
      safeCloseDialog(el);
    }
  }, [open]);

  useDialogCompatOutsideDismiss(dialogRef, open && !busy, onClose);

  useEffect(() => {
    if (!error && !errorCode) return;
    const raf = window.requestAnimationFrame(() => {
      recoveryCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [error, errorCode]);

  const icuClientId = oauthConfig?.icuClientId || (import.meta as any).env?.VITE_INTERVALS_ICU_CLIENT_ID || '';
  const stravaClientId = oauthConfig?.stravaClientId || (import.meta as any).env?.VITE_STRAVA_CLIENT_ID || '';
  const isStravaAtCapacity = Boolean(oauthConfig?.stravaAtCapacity);

  const handleIcuOAuthLogin = () => {
    setOauthError(null);
    analytics.trackImmediate('auth_click_icu', { surface: 'auth_modal', configured: Boolean(icuClientId) });
    if (!icuClientId) {
      setShowIcuKeyForm(true);
      setOauthError(
        pick(
          '当前环境未配置 Intervals.icu OAuth Client ID，可直接用下方 API Key 登录',
          'Intervals.icu OAuth Client ID is not configured here. Sign in with your API Key below.'
        )
      );
      return;
    }
    const state = safeRandomUUID();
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
    setOauthError(null);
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
      setOauthError(
        pick(
          '当前环境未配置 STRAVA_CLIENT_ID，请使用 Intervals.icu 或邮箱登录',
          'STRAVA_CLIENT_ID is not configured here. Please sign in with Intervals.icu or email.'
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
    setOauthError(null);
    analytics.track('auth_click_icu_key', { surface: 'auth_modal', action: 'submit' });
    setBusy(true);
    setBusyLabel(pick('正在验证 Intervals.icu 身份…', 'Verifying Intervals.icu credentials…'));
    try {
      const res = await apiClient.loginWithIcuKey(icuApiKey.trim(), icuAthleteId.trim() || undefined);
      setIcuApiKey('');
      onAuthenticated(res.user, res.state);
      onClose();
    } catch (err: any) {
      setOauthError(err.message);
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  const handleLocalDevLogin = async () => {
    setOauthError(null);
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
      setOauthError(err.message);
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  const switchToRegisterWithPrefill = () => {
    analytics.track('auth_not_found_switch_register', {
      hasPassword: password.length >= 6,
    });
    setEmailMode('register');
    setError(null);
    setErrorCode(null);
    setErrorOAuthProvider(null);
    window.setTimeout(() => {
      if (password.length < 6) {
        passwordInputRef.current?.focus();
      } else {
        nicknameInputRef.current?.focus();
      }
    }, 50);
  };

  const clearEmailError = () => {
    setError(null);
    setErrorCode(null);
    setErrorOAuthProvider(null);
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setOauthError(null);
    clearEmailError();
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
      const rawProvider = err?.oauthProvider;
      if (
        rawCode === 'ACCOUNT_NOT_FOUND' ||
        /尚未注册|not registered|no account found/i.test(String(err?.message || ''))
      ) {
        setErrorCode('ACCOUNT_NOT_FOUND');
      } else if (rawCode === 'OAUTH_ONLY_ACCOUNT') {
        setErrorCode('OAUTH_ONLY_ACCOUNT');
        setErrorOAuthProvider(
          rawProvider === 'strava' || rawProvider === 'both' || rawProvider === 'icu'
            ? rawProvider
            : 'icu'
        );
      } else if (
        rawCode === 'ACCOUNT_ALREADY_EXISTS' ||
        /已注册|already registered/i.test(String(err?.message || ''))
      ) {
        setErrorCode('ACCOUNT_ALREADY_EXISTS');
      } else if (rawCode === 'WRONG_PASSWORD') {
        setErrorCode('WRONG_PASSWORD');
      }
      setError(err.message);
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  };

  const trimmedEmail = email.trim();
  const resolvedOAuthProvider = errorOAuthProvider || 'icu';
  const oauthProviderLabel =
    resolvedOAuthProvider === 'both'
      ? 'Intervals.icu / Strava'
      : resolvedOAuthProvider === 'strava'
        ? 'Strava'
        : 'Intervals.icu';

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
      className="m-auto w-[calc(100%-24px)] max-w-md max-h-[calc(100dvh-24px)] overflow-y-auto overscroll-contain rounded-[22px] bg-white border-0 p-0 text-[#18181B] shadow-2xl"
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
            className="w-10 h-10 -mr-1.5 rounded-xl text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] flex items-center justify-center text-lg disabled:opacity-40 shrink-0"
          >
            ×
          </button>
        </div>

        {oauthError && (
          <div role="alert" className="p-3 rounded-xl bg-[#FEF2F0] text-[#B42318] text-xs leading-relaxed">
            {oauthError}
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
            className="btn-surface w-full min-h-[48px] px-4 rounded-xl text-[13px] sm:text-xs font-semibold flex items-center justify-between gap-2 disabled:opacity-50"
          >
            <span className="inline-flex items-center gap-2.5 text-[#18181B] min-w-0">
              <img
                src={INTERVALS_BRAND_ICON_SRC}
                alt="Intervals.icu"
                width={20}
                height={20}
                decoding="sync"
                className="w-5 h-5 rounded-[5px] object-cover shrink-0"
              />
              <span className="truncate">
                {pick('Intervals.icu 一键登录', 'Continue with Intervals.icu')}
              </span>
            </span>
            <span className="hidden sm:inline text-[10px] font-medium text-[#71717A] shrink-0">
              {pick('Garmin · 高驰 · Wahoo', 'Garmin · COROS · Wahoo')}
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
                  clearEmailError();
                }}
                className={`min-h-[34px] px-3 py-1 rounded-md text-xs sm:text-[11px] transition-all ${
                  emailMode === 'login' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                {pick('邮箱登录', 'Sign in')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEmailMode('register');
                  clearEmailError();
                }}
                className={`min-h-[34px] px-3 py-1 rounded-md text-xs sm:text-[11px] transition-all ${
                  emailMode === 'register' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                {pick('注册新账号', 'Create account')}
              </button>
            </div>
          </div>

          <input
            ref={emailInputRef}
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (errorCode) clearEmailError();
            }}
            placeholder={pick('邮箱地址（如 rider@example.com）', 'Email address (e.g. rider@example.com)')}
            className="field w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-base sm:text-xs"
          />

          <input
            ref={passwordInputRef}
            type="password"
            autoComplete={emailMode === 'register' ? 'new-password' : 'current-password'}
            required
            minLength={6}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (errorCode === 'WRONG_PASSWORD') clearEmailError();
            }}
            placeholder={pick('密码（至少 6 位）', 'Password (min. 6 characters)')}
            className="field w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-base sm:text-xs"
          />

          {emailMode === 'register' && (
            <input
              ref={nicknameInputRef}
              type="text"
              autoComplete="nickname"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder={pick('骑友昵称（选填）', 'Display name (optional)')}
              className="field w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-base sm:text-xs"
            />
          )}

          {(error || errorCode) && (
            <div
              ref={recoveryCardRef}
              role={
                errorCode === 'ACCOUNT_NOT_FOUND' ||
                errorCode === 'OAUTH_ONLY_ACCOUNT' ||
                errorCode === 'ACCOUNT_ALREADY_EXISTS'
                  ? 'status'
                  : 'alert'
              }
              className={`rounded-2xl p-3.5 text-xs space-y-2.5 ${
                errorCode === 'ACCOUNT_NOT_FOUND' ||
                errorCode === 'OAUTH_ONLY_ACCOUNT' ||
                errorCode === 'ACCOUNT_ALREADY_EXISTS'
                  ? 'bg-[#FFF8F5] ring-1 ring-[#F3DFD6] text-[#18181B]'
                  : 'bg-[#FEF2F0] text-[#B42318]'
              }`}
            >
              {errorCode === 'ACCOUNT_NOT_FOUND' ? (
                <>
                  <div className="flex items-center gap-2 font-semibold text-[#18181B] leading-snug">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                    <span>{pick('该邮箱尚未注册账号', 'No account found for this email.')}</span>
                  </div>
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={switchToRegisterWithPrefill}
                      className="btn-primary w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-semibold flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5 leading-snug text-center min-w-0 disabled:opacity-50"
                    >
                      {isEn ? (
                        <>
                          <span>Create account with</span>
                          <span className="max-w-full truncate">{trimmedEmail}</span>
                        </>
                      ) : (
                        <>
                          <span>用</span>
                          <span className="max-w-full truncate">{trimmedEmail}</span>
                          <span>一键去注册</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        analytics.track('auth_not_found_oauth_click', { provider: 'icu' });
                        handleIcuOAuthLogin();
                      }}
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-medium bg-white hover:bg-[#F5F5F2] active:scale-[0.98] text-[#18181B] ring-1 ring-[#EAEAE4] transition-colors flex items-center justify-center gap-2 leading-snug text-center disabled:opacity-50"
                    >
                      <img
                        src={INTERVALS_BRAND_ICON_SRC}
                        alt=""
                        width={16}
                        height={16}
                        decoding="sync"
                        className="w-4 h-4 rounded-[4px] object-cover shrink-0"
                      />
                      <span>
                        {pick(
                          '之前通过 Intervals.icu 登录？直接授权',
                          'Used Intervals.icu before? Continue with Intervals.icu'
                        )}
                      </span>
                    </button>
                  </div>
                </>
              ) : errorCode === 'OAUTH_ONLY_ACCOUNT' ? (
                <>
                  <div className="flex items-start gap-2 leading-snug text-[#18181B]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 shrink-0" />
                    <span className="font-medium">
                      {pick(
                        `该账号通过 ${oauthProviderLabel} 授权创建（未设置独立密码）`,
                        `This account was created via ${oauthProviderLabel} OAuth (no password set).`
                      )}
                    </span>
                  </div>
                  <div className="flex flex-col gap-2">
                    {(resolvedOAuthProvider === 'icu' || resolvedOAuthProvider === 'both') && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          analytics.track('auth_oauth_only_recovery_click', { provider: 'icu' });
                          handleIcuOAuthLogin();
                        }}
                        className="btn-primary w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        <img
                          src={INTERVALS_BRAND_ICON_SRC}
                          alt=""
                          width={16}
                          height={16}
                          decoding="sync"
                          className="w-4 h-4 rounded-[4px] object-cover shrink-0"
                        />
                        <span>
                          {pick('使用 Intervals.icu 一键登录', 'Continue with Intervals.icu')}
                        </span>
                      </button>
                    )}
                    {(resolvedOAuthProvider === 'strava' || resolvedOAuthProvider === 'both') && (
                      <ConnectWithStravaButton
                        fullWidth
                        disabled={busy}
                        onClick={() => {
                          analytics.track('auth_oauth_only_recovery_click', { provider: 'strava' });
                          void handleStravaOAuthLogin();
                        }}
                      />
                    )}
                  </div>
                </>
              ) : errorCode === 'ACCOUNT_ALREADY_EXISTS' ? (
                <>
                  <div className="leading-relaxed">{error}</div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setEmailMode('login');
                      clearEmailError();
                      window.setTimeout(() => passwordInputRef.current?.focus(), 40);
                    }}
                    className="btn-primary w-full min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
                  >
                    {pick('切换到登录（已保留邮箱）', 'Switch to Sign in')}
                  </button>
                </>
              ) : errorCode === 'WRONG_PASSWORD' ? (
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span>{pick('邮箱或密码不正确', 'Incorrect email or password.')}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      analytics.track('auth_not_found_oauth_click', { provider: 'icu', from: 'wrong_password' });
                      handleIcuOAuthLogin();
                    }}
                    className="text-[#B42318] font-medium underline underline-offset-2 shrink-0"
                  >
                    {pick('改用 Intervals.icu 登录', 'Use Intervals.icu')}
                  </button>
                </div>
              ) : (
                <div className="leading-relaxed">{error}</div>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || !trimmedEmail || password.length < 6}
            className="btn-surface w-full min-h-[44px] py-2.5 rounded-xl text-[13px] sm:text-xs font-semibold disabled:opacity-45"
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
