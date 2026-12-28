import { useEffect, useRef, useState } from 'react';
import { useIntervalsOAuth } from '../hooks/useIntervalsOAuth';

const processedOAuthCodes = new Set<string>();

/**
 * Unified OAuth callback page for Intervals.icu (/oauth/callback) & Strava (/oauth/strava/callback).
 */
export function OAuthCallback() {
  const isStrava = window.location.pathname === '/oauth/strava/callback';
  const { handleCallback, error: icuError } = useIntervalsOAuth();
  const [status, setStatus] = useState<'processing' | 'success' | 'error'>('processing');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const hasProcessed = useRef(false);

  useEffect(() => {
    if (hasProcessed.current) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (code && processedOAuthCodes.has(code)) return;
    hasProcessed.current = true;
    if (code) processedOAuthCodes.add(code);
    const state = params.get('state');
    const oauthError = params.get('error');

    if (oauthError || !code) {
      setErrorMsg(params.get('error_description') || oauthError || '授权被取消或缺少授权码');
      setStatus('error');
      return;
    }

    if (isStrava) {
      fetch('/api/strava/oauth/token', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
        .then(async (resp) => {
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.error || `Strava 授权失败 (${resp.status})`);
          setStatus('success');
        })
        .catch((err: any) => {
          setErrorMsg(err.message || 'Strava 授权交换失败');
          setStatus('error');
        });
      return;
    }

    if (!state) {
      setErrorMsg('缺少 OAuth state 参数');
      setStatus('error');
      return;
    }

    handleCallback(code, state).then((ok) => {
      setStatus(ok ? 'success' : 'error');
    });
  }, [handleCallback, isStrava]);

  useEffect(() => {
    if (status !== 'success') return;
    const returnTo = sessionStorage.getItem('chub_oauth_return_to') || '/connections';
    sessionStorage.removeItem('chub_oauth_return_to');
    const timer = setTimeout(() => {
      window.location.href = returnTo;
    }, 900);
    return () => clearTimeout(timer);
  }, [status]);

  const providerLabel = isStrava ? 'Strava' : 'Intervals.icu';

  return (
    <div className="min-h-screen bg-[#F6F6F3] text-[#111214] flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white border border-[#E5E4DF] p-8 text-center space-y-3 shadow-sm">
        {status === 'success' ? (
          <>
            <div className="w-10 h-10 mx-auto rounded-full bg-[#111214] text-white flex items-center justify-center text-base">
              ✓
            </div>
            <h1 className="text-lg font-semibold text-[#111214]">{providerLabel} 连接成功</h1>
            <p className="text-xs text-[#5E626B]">Token 已安全加密存入服务端 TokenVault，即将返回连接中心…</p>
          </>
        ) : status === 'error' ? (
          <>
            <div className="w-10 h-10 mx-auto rounded-full bg-[#FEF2F0] text-[#D94E1F] flex items-center justify-center text-base font-bold">
              !
            </div>
            <h1 className="text-lg font-semibold text-[#111214]">{providerLabel} 连接失败</h1>
            <p className="text-xs text-[#5E626B]">{errorMsg || icuError || '授权过程中出现错误'}</p>
            <button
              type="button"
              onClick={() => {
                const returnTo = sessionStorage.getItem('chub_oauth_return_to') || '/';
                sessionStorage.removeItem('chub_oauth_return_to');
                window.location.href = returnTo;
              }}
              className="mt-2 px-4 py-2 bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium rounded-lg"
            >
              返回重新登录
            </button>
          </>
        ) : (
          <>
            <span className="inline-block w-7 h-7 border-2 border-[#E5E4DF] border-t-[#111214] rounded-full animate-spin" />
            <h1 className="text-base font-semibold text-[#111214]">正在安全连接 {providerLabel}…</h1>
          </>
        )}
      </div>
    </div>
  );
}
