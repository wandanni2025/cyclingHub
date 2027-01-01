import { useState, useEffect, useCallback } from 'react';
import { getCurrentLocale } from '../i18n';
import { apiClient } from '../services/apiClient';
import { safeRandomUUID } from '../utils/dialogCompat';

const OAUTH_STATE_KEY = 'intervals_icu_oauth_state';

export interface AthleteInfo {
  id: string;
  name: string;
  ftp?: number;
}

/**
 * Intervals.icu OAuth2 hook — strictly scoped to the authenticated user's session.
 * Never caches another user's identity in localStorage across logouts.
 */
export function useIntervalsOAuth(options?: { passive?: boolean }) {
  const passive = Boolean(options?.passive);
  const [connected, setConnected] = useState(false);
  const [athlete, setAthleteState] = useState<AthleteInfo | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorizeUrl] = useState<string | null>(null);

  const syncFromStorage = useCallback(() => {
    if (passive) return;
    apiClient
      .getState()
      .then((env) => {
        if (!env.authenticated || !env.state) {
          setConnected(false);
          setAthleteState(null);
          return;
        }
        const icu = env.state.connections.icu;
        setConnected(Boolean(icu.connected));
        if (icu.connected && icu.athleteId) {
          setAthleteState({
            id: icu.athleteId,
            name: icu.athleteName || (getCurrentLocale() === 'en' ? 'Intervals Athlete' : 'Intervals 骑友'),
            ftp: env.state.profile.ftp,
          });
        } else {
          setAthleteState(null);
        }
      })
      .catch(() => {
        // Keep existing state on transient offline errors
      });
  }, [passive]);

  useEffect(() => {
    if (
      passive ||
      window.location.pathname === '/oauth/callback' ||
      window.location.pathname === '/oauth/strava/callback'
    ) {
      return;
    }
    syncFromStorage();
  }, [passive, syncFromStorage]);

  const disconnect = useCallback(async () => {
    try {
      await apiClient.disconnectIcu();
    } catch {
      // ignore offline error
    }
    setConnected(false);
    setAthleteState(null);
  }, []);

  const connect = useCallback((fallbackClientId?: unknown) => {
    const clientId =
      (import.meta as any).env?.VITE_INTERVALS_ICU_CLIENT_ID ||
      (typeof fallbackClientId === 'string' ? fallbackClientId : undefined);
    const redirectUri = `${window.location.origin}/oauth/callback`;
    if (!clientId) {
      setError(
        getCurrentLocale() === 'en'
          ? 'Please configure VITE_INTERVALS_ICU_CLIENT_ID and server SECRET (or connect with an API Key).'
          : '请先在 .env 中配置 VITE_INTERVALS_ICU_CLIENT_ID 与服务端 SECRET（或使用 API Key 连接）'
      );
      return;
    }
    const state = safeRandomUUID();
    sessionStorage.setItem(OAUTH_STATE_KEY, state);
    localStorage.setItem(OAUTH_STATE_KEY, state);
    const returnPath = window.location.pathname || '/';
    sessionStorage.setItem('chub_oauth_return_to', returnPath);
    localStorage.setItem('chub_oauth_return_to', returnPath);

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'SETTINGS:WRITE,ACTIVITY:READ,CALENDAR:WRITE,WELLNESS:READ',
      state,
    });
    window.location.href = `https://intervals.icu/oauth/authorize?${params.toString()}`;
  }, []);

  const handleCallback = useCallback(async (code: string, state: string): Promise<boolean> => {
    const savedState = sessionStorage.getItem(OAUTH_STATE_KEY) || localStorage.getItem(OAUTH_STATE_KEY);
    if (!savedState || savedState !== state) {
      // Mobile WebView refresh recovery: if user already finished OAuth moments ago and refreshed the callback URL,
      // recognize the active authenticated ICU connection instead of throwing a false CSRF error.
      if (!savedState) {
        const existingEnv = await apiClient.getState().catch(() => null);
        if (existingEnv?.authenticated && existingEnv.state?.connections?.icu?.connected) {
          const icu = existingEnv.state.connections.icu;
          setAthleteState({
            id: String(icu.athleteId || '0'),
            name: icu.athleteName || (getCurrentLocale() === 'en' ? 'Intervals Athlete' : 'Intervals 骑友'),
            ftp: existingEnv.state.profile.ftp,
          });
          setConnected(true);
          return true;
        }
      }
      setError(
        getCurrentLocale() === 'en'
          ? 'OAuth state expired or the page was refreshed twice. Please reconnect.'
          : 'OAuth 状态已过期或页面被重复刷新，请返回重新连接'
      );
      return false;
    }

    setConnecting(true);
    setError(null);
    const redirectUri = `${window.location.origin}/oauth/callback`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000);
    try {
      const resp = await fetch('/api/icu/oauth/token', {
        method: 'POST',
        credentials: 'include',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, redirect_uri: redirectUri }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        // Check if a duplicate preload/refresh already completed the ICU connection on this session
        const existingEnv = await apiClient.getState().catch(() => null);
        if (existingEnv?.authenticated && existingEnv.state?.connections?.icu?.connected) {
          setConnected(true);
          setConnecting(false);
          return true;
        }
        throw new Error(
          data.error ||
            (resp.status === 502 || resp.status === 504
              ? getCurrentLocale() === 'en'
                ? 'Intervals.icu timed out while connecting. Please go back and try again.'
                : '服务端连接 Intervals.icu 暂时超时，请返回重新点击登录'
              : getCurrentLocale() === 'en'
                ? `Token exchange failed (${resp.status})`
                : `Token 交换失败 (${resp.status})`)
        );
      }

      setAthleteState({
        id: String(data.athleteId || '0'),
        name: data.athleteName || (getCurrentLocale() === 'en' ? 'Intervals Athlete' : 'Intervals 骑友'),
        ftp: data.ftp,
      });
      setConnected(true);
      setConnecting(false);
      return true;
    } catch (err: any) {
      setError(
        err?.name === 'AbortError'
          ? getCurrentLocale() === 'en'
            ? 'Connection to Intervals.icu timed out. Please retry.'
            : '连接 Intervals.icu 超时（跨境网络偶发波动），请返回重试'
          : err?.message || (getCurrentLocale() === 'en' ? 'Intervals.icu connection failed' : 'Intervals.icu 连接失败')
      );
      setConnecting(false);
      return false;
    } finally {
      clearTimeout(timeoutId);
    }
  }, []);

  return {
    athlete,
    connected,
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
