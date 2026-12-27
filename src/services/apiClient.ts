import type {
  ActivityRecord,
  AthleteProfile,
  HexagonReport,
  NutritionDayPlan,
  RacePlanInput,
  StravaWritebackSettings,
  TrainingPlan,
  Workout,
} from '../types';

export interface ServerHealth {
  ok: boolean;
  deployRegion: string;
  llm: {
    provider: string;
    model: string;
    configured: boolean;
    source: string;
  };
  oauth: {
    icuConfigured: boolean;
    stravaConfigured: boolean;
    overseasRelayEnabled: boolean;
  };
}

export interface ClientAppState {
  profile: AthleteProfile;
  connections: {
    icu: { connected: boolean; athleteId?: string; athleteName?: string; connectedAt?: string };
    strava: { connected: boolean; athleteId?: string; athleteName?: string; scopes?: string; connectedAt?: string };
  };
  stravaWritebackSettings: StravaWritebackSettings;
  stravaRateLimit: {
    shortUsage: number;
    shortLimit: number;
    dailyUsage: number;
    dailyLimit: number;
    updatedAt: string;
  };
  writebackLogs: Array<{
    id: string;
    activityId: string;
    activityName: string;
    template: 'compact' | 'detailed';
    payloadHash: string;
    status: 'written' | 'skipped' | 'preview' | 'failed';
    detail: string;
    timestamp: string;
  }>;
  activities: ActivityRecord[];
  activePlan: TrainingPlan | null;
  orders: Array<{
    orderNo: string;
    sku: string;
    channel: string;
    amountYuan: number;
    status: string;
    createdAt: string;
  }>;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof ArrayBuffer || init?.body instanceof Uint8Array
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data as T;
}

export const apiClient = {
  getHealth: () => apiFetch<ServerHealth>('/api/health'),
  getState: () => apiFetch<ClientAppState>('/api/state'),
  updateProfile: (patch: Partial<AthleteProfile>) =>
    apiFetch<{ profile: AthleteProfile }>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  redeemCode: (code: string) =>
    apiFetch<{ ok: boolean; label: string; profile: AthleteProfile }>('/api/membership/redeem', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  domesticPay: (sku: 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year', channel: 'alipay_f2f' | 'wechat_native', confirmMockPay = true) =>
    apiFetch<{ ok: boolean; message: string; profile: AthleteProfile; order: any }>('/api/membership/domestic-pay', {
      method: 'POST',
      body: JSON.stringify({ sku, channel, confirmMockPay }),
    }),

  resetToFree: () =>
    apiFetch<{ ok: boolean; profile: AthleteProfile }>('/api/membership/reset-free', {
      method: 'POST',
    }),

  uploadFitFile: async (file: File) => {
    const buf = await file.arrayBuffer();
    return apiFetch<{ ok: boolean; activity: ActivityRecord }>('/api/activities/upload-fit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
      },
      body: buf,
    });
  },

  getHexagonReport: (cohort: {
    gender: 'ALL' | 'M' | 'F';
    weightBand: 'ALL' | '<55' | '55-65' | '65-75' | '75+';
    ageGroup: 'ALL' | '18-29' | '30-39' | '40-49' | '50+';
    province: string;
  }, withAiAdvice = false) =>
    apiFetch<{ report: HexagonReport; aiAdvice?: string; aiModel?: string }>('/api/hexagon/report', {
      method: 'POST',
      body: JSON.stringify({ cohort, withAiAdvice }),
    }),

  generatePlan: (input: RacePlanInput, withAiBrief = true) =>
    apiFetch<{ plan: TrainingPlan }>('/api/plan/generate', {
      method: 'POST',
      body: JSON.stringify({ input, withAiBrief }),
    }),

  applyPlanReplacement: () =>
    apiFetch<{ ok: boolean; plan: TrainingPlan }>('/api/plan/apply-replacement', {
      method: 'POST',
    }),

  syncWorkoutToIcu: (workout: Workout, date: string, confirmed: boolean) => {
    const legacyToken = localStorage.getItem('intervals_icu_access_token');
    return apiFetch<{ ok: boolean; event: any; verification: any }>('/api/icu/sync-workout', {
      method: 'POST',
      headers: legacyToken ? { Authorization: `Bearer ${legacyToken}` } : {},
      body: JSON.stringify({ workout, date, confirmed }),
    });
  },

  syncNoteToIcu: (note: NutritionDayPlan, confirmed: boolean) => {
    const legacyToken = localStorage.getItem('intervals_icu_access_token');
    return apiFetch<{ ok: boolean; event: any; workoutsUnchanged: boolean }>('/api/icu/sync-note', {
      method: 'POST',
      headers: legacyToken ? { Authorization: `Bearer ${legacyToken}` } : {},
      body: JSON.stringify({ note, confirmed }),
    });
  },

  disconnectIcu: () => apiFetch<{ ok: boolean }>('/api/icu/disconnect', { method: 'POST' }),
  disconnectStrava: () => apiFetch<{ ok: boolean }>('/api/strava/disconnect', { method: 'POST' }),

  updateWritebackSettings: (patch: Partial<StravaWritebackSettings>) =>
    apiFetch<{ ok: boolean; settings: StravaWritebackSettings }>('/api/strava/writeback/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  previewStravaWriteback: (activityId: string, existingDescription: string) =>
    apiFetch<{
      ok: boolean;
      mode: string;
      blockText: string;
      mergedDescription: string;
      changed: boolean;
      skippedReason?: string;
      payloadHash: string;
      aiOneLiner?: string;
    }>('/api/strava/writeback/preview', {
      method: 'POST',
      body: JSON.stringify({ activityId, existingDescription }),
    }),

  executeStravaWriteback: (activityId: string, existingDescription?: string, forceRewrite = false) =>
    apiFetch<{
      ok: boolean;
      mode: string;
      mergedDescription: string;
      changed: boolean;
      skippedReason?: string;
      payloadHash: string;
    }>('/api/strava/writeback/execute', {
      method: 'POST',
      body: JSON.stringify({ activityId, existingDescription, forceRewrite }),
    }),
};
