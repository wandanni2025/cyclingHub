import { useEffect, useRef, useState } from 'react';
import { useIntervalsOAuth } from '../hooks/useIntervalsOAuth';

/**
 * OAuth callback page — handles the redirect from Intervals.icu authorization.
 * Extracts the authorization code from URL params, exchanges it for an access token,
 * then redirects back to the main app.
 */
export function OAuthCallback() {
  const { handleCallback, connecting: _connecting, error } = useIntervalsOAuth();
  const [status, setStatus] = useState<'processing' | 'success' | 'error'>('processing');
  const hasProcessed = useRef(false);

  useEffect(() => {
    // 用 ref flag 防止重复调用（React StrictMode 双重挂载 + handleCallback 引用变化都安全）
    if (hasProcessed.current) return;
    hasProcessed.current = true;

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const oauthError = params.get('error');

    if (oauthError) {
      setStatus('error');
      return;
    }

    if (!code || !state) {
      setStatus('error');
      return;
    }

    handleCallback(code, state).then(success => {
      if (success) {
        setStatus('success');
      } else {
        setStatus('error');
      }
    });
  }, []);

  // 连接成功后自动跳转回首页（短暂停留让用户看到成功提示）
  useEffect(() => {
    if (status !== 'success') return;
    const timer = setTimeout(() => {
      window.location.href = '/';
    }, 800);
    return () => clearTimeout(timer);
  }, [status]);

  if (status === 'success') {
    return (
      <div className="min-h-screen bg-gray-950 text-gray-100 flex items-center justify-center">
        <div className="text-center">
          <div className="text-4xl mb-4">✅</div>
          <h1 className="text-xl font-bold text-white mb-2">连接成功！</h1>
        </div>
      </div>
    );
  }

  if (status === 'error' || error) {
    return (
      <div className="min-h-screen bg-gray-950 text-gray-100 flex items-center justify-center">
        <div className="text-center">
          <div className="text-4xl mb-4">❌</div>
          <h1 className="text-xl font-bold text-white mb-2">连接失败</h1>
          <p className="text-gray-400 mb-4">
            {error || new URLSearchParams(window.location.search).get('error_description') || '授权过程中出现错误'}
          </p>
          <p className="text-gray-500 text-xs mb-4 max-w-md">
            如果反复出现此问题，请尝试清除浏览器缓存后重试，或检查浏览器是否阻止了本地存储。
          </p>
          <button
            onClick={() => { window.location.href = '/'; }}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-lg transition-colors"
          >
            返回首页
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 flex items-center justify-center">
      <div className="text-center">
        <span className="inline-block w-8 h-8 border-3 border-blue-500/30 border-t-blue-500 rounded-full animate-spin mb-4" />
        <h1 className="text-xl font-bold text-white mb-2">正在连接 Intervals.icu...</h1>
        <p className="text-gray-400">请稍候</p>
      </div>
    </div>
  );
}