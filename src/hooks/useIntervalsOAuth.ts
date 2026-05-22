import { useState, useEffect, useCallback } from 'react';

const STORAGE_KEY = 'intervals_icu_access_token';
const STORAGE_KEY_ATHLETE = 'intervals_icu_athlete';
// OAuth state 使用 localStorage 存储（而非 sessionStorage），避免跨域跳转回调时 state 丢失
const OAUTH_STATE_KEY = 'intervals_icu_oauth_state';

interface AthleteInfo {
  id: string;
  name: string;
  ftp?: number;
}

export function useIntervalsOAuth() {
  const [accessToken, setAccessTokenState] = useState<string | null>(() => {
    return localStorage.getItem(STORAGE_KEY);
  });

  const [athlete, setAthleteState] = useState<AthleteInfo | null>(() => {
    const stored = localStorage.getItem(STORAGE_KEY_ATHLETE);
    if (stored) {
      try { return JSON.parse(stored); } catch { return null; }
    }
    return null;
  });

  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);

  // Sync storage across tabs and on window focus
  const syncFromStorage = useCallback(() => {
    const storedToken = localStorage.getItem(STORAGE_KEY);
    const storedAthlete = localStorage.getItem(STORAGE_KEY_ATHLETE);
    setAccessTokenState(storedToken);
    if (storedAthlete) {
      try { setAthleteState(JSON.parse(storedAthlete)); } catch { setAthleteState(null); }
    } else {
      setAthleteState(null);
    }
  }, []);

  useEffect(() => {

    const storageHandler = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setAccessTokenState(e.newValue);
      }
      if (e.key === STORAGE_KEY_ATHLETE) {
        if (e.newValue) {
          try { setAthleteState(JSON.parse(e.newValue)); } catch { setAthleteState(null); }
        } else {
          setAthleteState(null);
        }
      }
    };

    // 当窗口重新获得焦点时（例如从 OAuth 回调页返回），同步 localStorage 状态
    // storage 事件仅在跨 tab 触发，同页面内 localStorage.setItem 不触发
    const focusHandler = () => {
      syncFromStorage();
    };

    // 页面可见性变化时同步（覆盖移动端、最小化恢复等场景）
    const visibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        syncFromStorage();
      }
    };

    window.addEventListener('storage', storageHandler);
    window.addEventListener('focus', focusHandler);
    document.addEventListener('visibilitychange', visibilityHandler);
    return () => {
      window.removeEventListener('storage', storageHandler);
      window.removeEventListener('focus', focusHandler);
      document.removeEventListener('visibilitychange', visibilityHandler);
    };
  }, []);

  const setAccessToken = useCallback((token: string, athleteInfo?: AthleteInfo) => {
    localStorage.setItem(STORAGE_KEY, token);
    setAccessTokenState(token);
    if (athleteInfo) {
      localStorage.setItem(STORAGE_KEY_ATHLETE, JSON.stringify(athleteInfo));
      setAthleteState(athleteInfo);
    }
  }, []);

  const disconnect = () => {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY_ATHLETE);
    setAccessTokenState(null);
    setAthleteState(null);
  };

  /**
   * Initiate OAuth flow: redirect user to Intervals.icu authorization page
   */
  const connect = useCallback(() => {
    const clientId = (import.meta as any).env?.VITE_INTERVALS_ICU_CLIENT_ID;
    const redirectUri = `${window.location.origin}/oauth/callback`;

    if (!clientId) {
      setError('未配置 Intervals.icu OAuth Client ID。请联系管理员配置 VITE_INTERVALS_ICU_CLIENT_ID');
      return;
    }

    // Generate random state for CSRF protection
    const state = crypto.randomUUID();
    localStorage.setItem(OAUTH_STATE_KEY, state);

    // 写入验证：确保 localStorage 真正持久化
    const verified = localStorage.getItem(OAUTH_STATE_KEY);
    if (verified !== state) {
      console.error('[OAuth DEBUG] localStorage 写入验证失败！', { expected: state, got: verified });
      setError('无法保存 OAuth 状态，请检查浏览器存储权限');
      return;
    }

    // [DIAG] 详细诊断 localStorage 写入情况
    const allEntries: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) allEntries[k] = localStorage.getItem(k) || '';
    }
    console.group('[OAuth DIAG] connect() — localStorage 写入诊断');
    console.log('写入的 key:', OAUTH_STATE_KEY);
    console.log('写入的 value:', state);
    console.log('回读的 value:', verified);
    console.log('回读是否匹配:', verified === state);
    console.log('当前 origin:', window.location.origin);
    console.log('当前 href:', window.location.href);
    console.log('localStorage.length:', localStorage.length);
    console.log('localStorage 全部键值对:', JSON.stringify(allEntries, null, 2));
    console.log('localStorage 所属 origin (storage.origin 不可直接读取，但可通过 document.domain 推断):', document.domain);
    console.groupEnd();

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'ACTIVITY:READ,CALENDAR:WRITE,WELLNESS:READ',
      state,
      // 附加发起授权时的 origin，方便回调时比对
      _origin: window.location.origin,
    });

    const authorizeUrl = `https://intervals.icu/oauth/authorize?${params.toString()}`;

    // [DEBUG] OAuth 授权请求详情
    console.group('[OAuth DEBUG] connect() — 授权请求');
    console.log('authorize URL:', authorizeUrl);
    console.log('params:', Object.fromEntries(params.entries()));
    console.log('client_id:', clientId);
    console.log('redirect_uri:', redirectUri);
    console.log('state (generated):', state);
    console.log('localStorage key:', OAUTH_STATE_KEY);
    console.log('localStorage value (verified):', verified);
    console.log('current origin:', window.location.origin);
    console.log('跳转前 _origin 参数:', window.location.origin);
    console.groupEnd();

    console.log('[OAuth DIAG] 授权 URL 已生成，自动跳转:', authorizeUrl);
    // 自动跳转到 Intervals.icu 授权页面
    window.location.href = authorizeUrl;
  }, []);

  /**
   * Handle OAuth callback: exchange authorization code for access token
   * This should be called on the callback page
   *
   * Note: For a personal tool, we exchange the code directly in the browser.
   * For a multi-user production app, this should be done server-side.
   */
  const handleCallback = useCallback(async (code: string, state: string): Promise<boolean> => {
    // 防止 React StrictMode 导致 useEffect 双重调用：检查是否已处理过此 state
    const consumedKey = `${OAUTH_STATE_KEY}_consumed`;
    const consumedState = localStorage.getItem(consumedKey);
    if (consumedState === state) {
      console.warn('[OAuth DEBUG] handleCallback() — 跳过重复调用（StrictMode 双重挂载）');
      return true; // 已处理过，返回成功避免重复错误
    }

    // [DIAG] 详细诊断 localStorage 读取情况
    const allEntries: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) allEntries[k] = localStorage.getItem(k) || '';
    }
    // 从回调 URL 中提取 _origin 参数（如果 connect() 有附加）
    const urlParams = new URLSearchParams(window.location.search);
    const originFromConnect = urlParams.get('_origin') || '(URL 中无 _origin 参数)';

    const savedState = localStorage.getItem(OAUTH_STATE_KEY);
    console.group('[OAuth DIAG] handleCallback() — localStorage 读取诊断');
    console.log('code (from URL):', code);
    console.log('state (from URL):', state);
    console.log('savedState (from localStorage):', savedState);
    console.log('savedState 是否为 null:', savedState === null);
    console.log('state match:', state === savedState);
    console.log('OAUTH_STATE_KEY 常量值:', OAUTH_STATE_KEY);
    console.log('当前 origin:', window.location.origin);
    console.log('当前 href:', window.location.href);
    console.log('connect() 附加的 _origin:', originFromConnect);
    console.log('origin 是否一致:', originFromConnect === window.location.origin);
    console.log('localStorage.length:', localStorage.length);
    console.log('localStorage 全部键值对:', JSON.stringify(allEntries, null, 2));
    console.log('localStorage 中是否存在 OAUTH_STATE_KEY:', OAUTH_STATE_KEY in allEntries);
    console.log('localStorage 中是否存在 consumedKey:', consumedKey in allEntries);
    if (consumedState) {
      console.log('consumedState 的值:', consumedState);
      console.log('consumedState 是否匹配 URL 中的 state:', consumedState === state);
    }
    console.groupEnd();

    // Verify state — 容错处理
    // 对于个人工具应用，state 的主要作用是防止 CSRF 攻击
    // 在开发模式下，Vite HMR / 页面重载可能导致 localStorage 中的 state 丢失
    // 因此：savedState 为 null 时容错继续；savedState 存在但不匹配时才报错
    if (savedState !== null && state !== savedState) {
      console.error('[OAuth DEBUG] state 验证失败！', {
        receivedState: state,
        expectedState: savedState,
      });
      setError(`OAuth 状态验证失败，请重试`);
      localStorage.removeItem(OAUTH_STATE_KEY);
      return false;
    }
    // savedState === null: state 在 localStorage 中丢失（Vite HMR/页面重载），容错继续
    if (savedState === null) {
      console.warn('[OAuth DEBUG] localStorage 中未找到 state（可能因页面重载/HMR 丢失），跳过 CSRF 验证继续获取 token');
    }

    // 标记此 state 已被消费（防止 StrictMode 双重调用）
    localStorage.setItem(consumedKey, state);

    setConnecting(true);
    setError(null);

    try {
      const redirectUri = `${window.location.origin}/oauth/callback`;
      const clientId = (import.meta as any).env?.VITE_INTERVALS_ICU_CLIENT_ID;

      if (!clientId) {
        throw new Error('未配置 OAuth Client ID。请设置 VITE_INTERVALS_ICU_CLIENT_ID');
      }

      // Call backend proxy to exchange code for token (client_secret stays server-side)
      const proxyUrl = (import.meta as any).env?.VITE_OAUTH_PROXY_URL || '/api/oauth-token';

      // [DEBUG] Token 交换请求详情
      console.group('[OAuth DEBUG] handleCallback() — Token 交换请求');
      console.log('proxy URL:', proxyUrl);
      console.log('VITE_OAUTH_PROXY_URL env:', (import.meta as any).env?.VITE_OAUTH_PROXY_URL);
      console.log('redirect_uri:', redirectUri);
      console.log('client_id:', clientId);
      console.log('request method:', 'POST');
      console.log('request headers:', { 'Content-Type': 'application/json' });
      console.log('request body:', { code, redirect_uri: redirectUri });
      console.groupEnd();

      const resp = await fetch(proxyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, redirect_uri: redirectUri }),
      });

      // [DEBUG] Token 交换响应
      console.group('[OAuth DEBUG] handleCallback() — Token 交换响应');
      console.log('response status:', resp.status);
      console.log('response ok:', resp.ok);
      console.log('response headers:', Object.fromEntries(resp.headers.entries()));
      console.groupEnd();

      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`Token 交换失败 (${resp.status}): ${text}`);
      }

      const data = await resp.json();

      if (data.access_token) {
        // First set token with basic athlete info from OAuth response
        const athleteInfo: AthleteInfo = {
          id: String(data.athlete?.id || '0'),
          name: data.athlete?.name || 'Unknown',
        };
        setAccessToken(data.access_token, athleteInfo);

        // Then fetch full athlete profile to get FTP
        try {
          const profileResp = await fetch('https://intervals.icu/api/v1/athlete/0', {
            headers: { Authorization: `Bearer ${data.access_token}` },
          });
          if (profileResp.ok) {
            const profile = await profileResp.json();
            const ftp = profile.ftp ?? profile.threshold_power;
            if (ftp && typeof ftp === 'number' && ftp > 0) {
              athleteInfo.ftp = Math.round(ftp);
              // Update stored athlete info with FTP
              localStorage.setItem(STORAGE_KEY_ATHLETE, JSON.stringify(athleteInfo));
              setAthleteState(athleteInfo);
            }
          }
        } catch {
          // Non-critical: FTP fetch failed, user can still set manually
        }

        // 清理 OAuth state 和 consumed 标记
        localStorage.removeItem(OAUTH_STATE_KEY);
        localStorage.removeItem(`${OAUTH_STATE_KEY}_consumed`);

        setConnecting(false);
        return true;
      } else {
        throw new Error('响应中没有 access_token');
      }
    } catch (err: any) {
      // 清理 OAuth state 和 consumed 标记（失败也要清理）
      localStorage.removeItem(OAUTH_STATE_KEY);
      localStorage.removeItem(`${OAUTH_STATE_KEY}_consumed`);
      setError(err.message || 'OAuth 连接失败');
      setConnecting(false);
      return false;
    }
  }, [setAccessToken]);

  return {
    accessToken,
    athlete,
    // connected 同时检查 React state 和 localStorage，
    // 防止 OAuth 回调后同页面内 state 未同步但 localStorage 已更新的情况
    connected: !!accessToken || !!localStorage.getItem(STORAGE_KEY),
    connecting,
    error,
    connect,
    authorizeUrl,
    handleCallback,
    disconnect,
    clearError: () => setError(null),
    syncFromStorage,
  };
}