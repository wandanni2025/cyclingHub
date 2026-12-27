import { useEffect, useRef, useState } from 'react';
import { useIntervalsOAuth } from '../hooks/useIntervalsOAuth';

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
    hasProcessed.current = true;

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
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
    const timer = setTimeout(() => {
      window.location.href = '/connections';
    }, 900);
    return () => clearTimeout(timer);
  }, [status]);

  const providerLabel = isStrava ? 'Strava' : 'Intervals.icu';

  if (status === 'success') {
    return (
      <div className="min-h-screen bg-gray-950 text-gray-100 flex items-center justify-center">
        <div className="text-center space-y-2">
          <div className="text-4xl">✅</div>
          <h1 className="text-xl font-bold text-white">{providerLabel} 连接成功！</h1>
          <p className="text-xs text-gray-400">Token 已安全加密存入服务端 TokenVault，即将返回连接中心...</p>
        </div>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="min-h-screen bg-gray-950 text-gray-100 flex items-center justify-center p-4">
        <div className="text-center max-w-md space-y-3">
          <div className="text-4xl">❌</div>
          <h1 className="text-xl font-bold text-white">{providerLabel} 连接失败</h1>
          <p className="text-sm text-gray-400">{errorMsg || icuError || '授权过程中出现错误'}</p>
          <button
            type="button"
            onClick={() => {
              window.location.href = '/connections';
            }}
            className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white text-sm font-medium rounded-lg"
          >
            返回连接中心
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 flex items-center justify-center">
      <div className="text-center">
        <span className="inline-block w-8 h-8 border-2 border-cyan-500/30 border-t-cyan-400 rounded-full animate-spin mb-4" />
        <h1 className="text-lg font-bold text-white">正在安全连接 {providerLabel}...</h1>
      </div>
    </div>
  );
}
