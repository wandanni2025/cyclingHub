import { useState, useEffect, useCallback } from 'react';
import { apiClient } from '../services/apiClient';

const STORAGE_KEY_ATHLETE = 'intervals_icu_athlete';
const OAUTH_STATE_KEY = 'intervals_icu_oauth_state';

export interface AthleteInfo {
  id: string;
  name: string;
  ftp?: number;
}

/**
 * Intervals.icu OAuth2 hook — tokens stay encrypted in backend TokenVault (never logged or kept plaintext in localStorage).
 */
export function useIntervalsOAuth() {
  const [connected, setConnected] = useState(false);
  const [athlete, setAthleteState] = useState<AthleteInfo | null>(() => {
    const stored = localStorage.getItem(STORAGE_KEY_ATHLETE);
    if (stored) {
      try {
        return JSON.parse(stored);
      } catch {
        return null;
      }
    }
    return null;
  });
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorizeUrl] = useState<string | null>(null);

  const syncFromStorage = useCallback(() => {
    apiClient
      .getState()
      .then((state) => {
        const icu = state.connections.icu;
        setConnected(Boolean(icu.connected));
        if (icu.connected && icu.athleteId) {
          const info: AthleteInfo = {
            id: icu.athleteId,
            name: icu.athleteName || 'Intervals 骑友',
            ftp: state.profile.ftp,
          };
          setAthleteState(info);
          localStorage.setItem(STORAGE_KEY_ATHLETE, JSON.stringify(info));
        } else {
          // Fallback check for legacy localStorage token during smooth migration
          const legacy = localStorage.getItem('intervals_icu_access_token');
          if (!legacy) {
            setAthleteState(null);
            localStorage.removeItem(STORAGE_KEY_ATHLETE);
          } else {
            setConnected(true);
          }
        }
      })
      .catch(() => {
        const legacy = localStorage.getItem('intervals_icu_access_token');
        setConnected(Boolean(legacy));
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
    localStorage.removeItem('intervals_icu_access_token');
    localStorage.removeItem(STORAGE_KEY_ATHLETE);
    setConnected(false);
    setAthleteState(null);
  }, []);

  const connect = useCallback(() => {
    const clientId = (import.meta as any).env?.VITE_INTERVALS_ICU_CLIENT_ID;
    const redirectUri = `${window.location.origin}/oauth/callback`;
    if (!clientId) {
      setError('请先在 .env 中配置 VITE_INTERVALS_ICU_CLIENT_ID 与服务端 SECRET');
      return;
    }
    const state = crypto.randomUUID();
    sessionStorage.setItem(OAUTH_STATE_KEY, state);
    localStorage.setItem(OAUTH_STATE_KEY, state);

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'ACTIVITY:READ,CALENDAR:WRITE,WELLNESS:READ',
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
    try {
      const resp = await fetch('/api/icu/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || `Token 交换失败 (${resp.status})`);

      const info: AthleteInfo = {
        id: String(data.athleteId || '0'),
        name: data.athleteName || 'Intervals 骑友',
        ftp: data.ftp,
      };
      localStorage.setItem(STORAGE_KEY_ATHLETE, JSON.stringify(info));
      sessionStorage.removeItem(OAUTH_STATE_KEY);
      localStorage.removeItem(OAUTH_STATE_KEY);
      setAthleteState(info);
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
