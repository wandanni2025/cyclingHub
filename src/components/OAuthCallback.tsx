import { useEffect, useRef, useState } from 'react';
import { useIntervalsOAuth } from '../hooks/useIntervalsOAuth';
import { useI18n } from '../i18n';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';

const processedOAuthCodes = new Set<string>();
const OAUTH_RETURN_KEY = 'chub_oauth_return_to';
const ICU_OAUTH_STATE_KEY = 'intervals_icu_oauth_state';

function getReturnPath(fallback: string): string {
  return (
    sessionStorage.getItem(OAUTH_RETURN_KEY) ||
    localStorage.getItem(OAUTH_RETURN_KEY) ||
    fallback
  );
}

function clearReturnPath() {
  sessionStorage.removeItem(OAUTH_RETURN_KEY);
  localStorage.removeItem(OAUTH_RETURN_KEY);
  sessionStorage.removeItem(ICU_OAUTH_STATE_KEY);
  localStorage.removeItem(ICU_OAUTH_STATE_KEY);
}

/**
 * Unified OAuth callback page for Intervals.icu (/oauth/callback) & Strava (/oauth/strava/callback).
 */
export function OAuthCallback() {
  const { pick } = useI18n();
  const isStrava = window.location.pathname === '/oauth/strava/callback';
  const { handleCallback, error: icuError } = useIntervalsOAuth();
  const [status, setStatus] = useState<'processing' | 'success' | 'error'>('processing');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [slowWait, setSlowWait] = useState(false);
  const hasProcessed = useRef(false);

  useEffect(() => {
    if (status !== 'processing') return;
    const t = setTimeout(() => setSlowWait(true), 4500);
    return () => clearTimeout(t);
  }, [status]);

  useEffect(() => {
    if (hasProcessed.current) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (code && processedOAuthCodes.has(code)) return;
    hasProcessed.current = true;
    if (code) processedOAuthCodes.add(code);
    const state = params.get('state');
    const oauthError = params.get('error');
    const provider = isStrava ? 'strava' : 'icu';
    const startedAt = Date.now();

    analytics.trackImmediate('oauth_callback_start', {
      provider,
      hasCode: Boolean(code),
      hasError: Boolean(oauthError),
    });

    if (oauthError || !code) {
      const msg =
        params.get('error_description') ||
        oauthError ||
        pick('授权被取消或缺少授权码', 'Authorization was cancelled or missing an authorization code.');
      analytics.trackImmediate(
        'oauth_callback_error',
        { provider, errorCategory: analytics.classifyError(msg) },
        Date.now() - startedAt
      );
      setErrorMsg(msg);
      setStatus('error');
      return;
    }

    if (isStrava) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);
      fetch('/api/strava/oauth/token', {
        method: 'POST',
        credentials: 'include',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
        .then(async (resp) => {
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) {
            const existingEnv = await apiClient.getState().catch(() => null);
            if (existingEnv?.authenticated && existingEnv.state?.connections?.strava?.connected) {
              analytics.trackImmediate('oauth_callback_success', { provider: 'strava', recovered: true }, Date.now() - startedAt);
              setStatus('success');
              return;
            }
            throw new Error(
              data.error ||
                (resp.status === 502 || resp.status === 504
                  ? pick('服务端连接 Strava 暂时超时，请返回重新点击登录', 'Strava timed out while connecting. Please go back and try again.')
                  : pick(`Strava 授权失败 (${resp.status})`, `Strava authorization failed (${resp.status})`))
            );
          }
          analytics.trackImmediate('oauth_callback_success', { provider: 'strava' }, Date.now() - startedAt);
          setStatus('success');
        })
        .catch((err: any) => {
          const msg =
            err?.name === 'AbortError'
              ? pick('连接 Strava 超时（跨境网络偶发波动），请点击下方重试', 'Connection to Strava timed out. Please retry below.')
              : err?.message || pick('Strava 授权交换失败', 'Failed to exchange Strava authorization code.');
          analytics.trackImmediate(
            'oauth_callback_error',
            { provider: 'strava', errorCategory: analytics.classifyError(msg) },
            Date.now() - startedAt
          );
          setErrorMsg(msg);
          setStatus('error');
        })
        .finally(() => clearTimeout(timeoutId));
      return;
    }

    if (!state) {
      analytics.trackImmediate(
        'oauth_callback_error',
        { provider: 'icu', errorCategory: 'oauth_state' },
        Date.now() - startedAt
      );
      setErrorMsg(pick('缺少 OAuth state 参数', 'Missing OAuth state parameter.'));
      setStatus('error');
      return;
    }

    handleCallback(code, state).then((ok) => {
      if (ok) {
        analytics.trackImmediate('oauth_callback_success', { provider: 'icu' }, Date.now() - startedAt);
      } else {
        analytics.trackImmediate(
          'oauth_callback_error',
          { provider: 'icu', errorCategory: 'exchange_failed' },
          Date.now() - startedAt
        );
      }
      setStatus(ok ? 'success' : 'error');
    });
  }, [handleCallback, isStrava]);

  useEffect(() => {
    if (status !== 'success') return;
    const returnTo = getReturnPath('/');
    clearReturnPath();
    const timer = setTimeout(() => {
      window.location.href = returnTo;
    }, 250);
    return () => clearTimeout(timer);
  }, [status]);

  const providerLabel = isStrava ? 'Strava' : 'Intervals.icu';

  return (
    <div translate="no" className="notranslate min-h-screen bg-[#F7F7F5] text-[#18181B] flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-[22px] bg-white p-8 text-center space-y-3">
        {status === 'success' ? (
          <>
            <div className="w-10 h-10 mx-auto rounded-full bg-[#F0FDF4] text-[#15803D] flex items-center justify-center text-base font-bold">
              ✓
            </div>
            <h1 className="text-lg font-semibold text-[#18181B]">
              {pick(`${providerLabel} 登录成功`, `${providerLabel} Connected`)}
            </h1>
            <p className="text-xs text-[#71717A]">
              {pick(
                '授权已完成，近 1 年骑行与功率数据将在后台自动加速同步，马上进入…',
                'Authorization complete. Your past 12 months of rides and power data are syncing in the background — redirecting now…'
              )}
            </p>
          </>
        ) : status === 'error' ? (
          <>
            <div className="w-10 h-10 mx-auto rounded-full bg-[#FEF2F0] text-[#D94E1F] flex items-center justify-center text-base font-bold">
              !
            </div>
            <h1 className="text-lg font-semibold text-[#18181B]">
              {pick(`${providerLabel} 连接失败`, `${providerLabel} Connection Failed`)}
            </h1>
            <p className="text-xs text-[#71717A] leading-relaxed">
              {errorMsg || icuError || pick('授权过程中出现错误', 'An error occurred during authorization.')}
            </p>
            <button
              type="button"
              onClick={() => {
                const returnTo = getReturnPath('/');
                clearReturnPath();
                window.location.href = returnTo;
              }}
              className="btn-primary mt-2 px-4 py-2 text-xs font-medium rounded-lg"
            >
              {pick('返回重新登录', 'Back to Sign In')}
            </button>
          </>
        ) : (
          <>
            <span className="inline-block w-7 h-7 border-2 border-[#E5E4DF] border-t-[#18181B] rounded-full animate-spin" />
            <h1 className="text-base font-semibold text-[#18181B]">
              {pick(`正在验证 ${providerLabel} 授权…`, `Verifying ${providerLabel} authorization…`)}
            </h1>
            <p className="text-xs text-[#A1A1AA] leading-relaxed">
              {slowWait
                ? pick(
                    '正在等待海外接口响应，最多 20 秒自动超时；验证通过后将秒进主页并在后台同步历史骑行。',
                    'Waiting for upstream response (times out automatically after 20s). Once verified, we will redirect you immediately while history syncs in the background.'
                  )
                : pick(
                    '验证身份通常仅需 2–4 秒，历史骑行数据会在进入后后台自动同步',
                    'Verification usually takes 2–4 seconds. Ride history will sync automatically in the background.'
                  )}
            </p>
            {slowWait && (
              <button
                type="button"
                onClick={() => {
                  const returnTo = getReturnPath('/');
                  clearReturnPath();
                  window.location.href = returnTo;
                }}
                className="btn-surface mt-2 px-3.5 py-1.5 rounded-lg text-[11px]"
              >
                {pick('取消并返回主页', 'Cancel & Return Home')}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
