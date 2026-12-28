import { useState, useEffect, useCallback } from 'react';
import { apiClient } from '../services/apiClient';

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
export function useIntervalsOAuth() {
  const [connected, setConnected] = useState(false);
  const [athlete, setAthleteState] = useState<AthleteInfo | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorizeUrl] = useState<string | null>(null);

  const syncFromStorage = useCallback(() => {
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
            name: icu.athleteName || 'Intervals 骑友',
            ftp: env.state.profile.ftp,
          });
        } else {
          setAthleteState(null);
        }
      })
      .catch(() => {
        setConnected(false);
        setAthleteState(null);
      });
  }, []);

  useEffect(() => {
    syncFromStorage();
    const focusHandler = () => syncFromStorage();
    window.addEventListener('focus', focusHandler);
    return () => window.removeEventListener('focus', focusHandler);
  }, [syncFromStorage]);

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
      setError('请先在 .env 中配置 VITE_INTERVALS_ICU_CLIENT_ID 与服务端 SECRET（或使用 API Key 连接）');
      return;
    }
    const state = crypto.randomUUID();
    sessionStorage.setItem(OAUTH_STATE_KEY, state);
    localStorage.setItem(OAUTH_STATE_KEY, state);
    sessionStorage.setItem('chub_oauth_return_to', window.location.pathname || '/');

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
      setError('OAuth CSRF 状态校验失败，请重新发起连接');
      return false;
    }

    setConnecting(true);
    setError(null);
    const redirectUri = `${window.location.origin}/oauth/callback`;
    try {
      const resp = await fetch('/api/icu/oauth/token', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, redirect_uri: redirectUri }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || `Token 交换失败 (${resp.status})`);

      sessionStorage.removeItem(OAUTH_STATE_KEY);
      localStorage.removeItem(OAUTH_STATE_KEY);
      setAthleteState({
        id: String(data.athleteId || '0'),
        name: data.athleteName || 'Intervals 骑友',
        ftp: data.ftp,
      });
      setConnected(true);
      setConnecting(false);
      return true;
    } catch (err: any) {
      setError(err.message || 'Intervals.icu 连接失败');
      setConnecting(false);
      return false;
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
