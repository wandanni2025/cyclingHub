import type {
  ActivityRecord,
  AthleteProfile,
  CalendarRangePayload,
  CoachBrainState,
  CoachChatFuelingCardData,
  CoachChatLoggedMeal,
  CoachChatLoggedMicronutrients,
  CoachChatLoggedStrength,
  CoachChatLoggedCrossSport,
  CoachChatMessage,
  CoachChatPlanPreviewCardData,
  CoachChatProfileUpdateReceipt,
  CoachChatQuota,
  CoachChatRideReviewCardData,
  CoachChatScheduledCalendar,
  CoachChatWeekPlanCardData,
  CoachMemoryProfile,
  CoachReplyFeedback,
  CoachReplyFeedbackReason,
  CoachStructuredCard,
  CrossSportActivityRecord,
  CustomFoodItem,
  CustomFuelProduct,
  DailyNutritionDashboard,
  DailyReportBannerInfo,
  DailyReviewPayload,
  FatigueDowngradeRecord,
  FoodItemEstimate,
  FtpEstimateReport,
  FtpSyncResponse,
  FtpSyncTargetsStatus,
  GpxRouteProfile,
  GpxSpecialtyRecommendation,
  HexagonReport,
  MealLogEntry,
  MealSlot,
  MicronutrientKey,
  MicronutrientLogEntry,
  MonthlyReviewPayload,
  YearlyReviewPayload,
  NutritionDayPlan,
  NutritionGapFillPlan,
  NutritionGoal,
  PeriodicReviewPeriod,
  PlanDayItem,
  PlanDayQuickAction,
  PlanRevisionResponse,
  ProgressCompareReport,
  RaceCarbLoadPlan,
  RacePlanInput,
  ScheduledWorkoutItem,
  ScheduledWorkoutSource,
  StravaWritebackSettings,
  StravaWritebackTemplate,
  StrengthActivityRecord,
  TodayCoachRecommendation,
  TrainingAudit30d,
  TrainingPlan,
  WeeklyEmailPrefsPayload,
  WeeklyReportBannerInfo,
  WeeklyReviewPayload,
  WellnessSnapshot,
  Workout,
  WorkoutFuelingPlan,
} from '../types';

export interface AuthUserInfo {
  id: string;
  accountMasked: string;
  emailMasked?: string;
  hasPassword?: boolean;
  accountKind: 'phone' | 'email' | 'icu' | 'strava';
  nickname: string;
  createdAt: string;
}

export interface MembershipRuntimeConfig {
  paymentMode: 'mbd_redeem' | 'direct_pay';
  wechatPayEnabled?: boolean;
  wechatPayPromoActive?: boolean;
  mockPayEnabled: boolean;
  mbdStoreUrl?: string;
  mbdUrls?: {
    pro_race?: string;
    pro_month?: string;
    pro_quarter?: string;
    pro_year?: string;
  };
}

export interface ServerHealth {
  ok: boolean;
  status?: 'healthy';
  region?: string;
  deployRegion: string;
  uptimeSec?: number;
  clientCountry?: string;
  oauth: {
    icuConfigured: boolean;
    icuClientId?: string;
    stravaConfigured: boolean;
    stravaClientId?: string;
    stravaAtCapacity?: boolean;
    stravaAthleteLimit?: number | null;
    overseasRelayEnabled: boolean;
    localDevCredentialsAvailable?: boolean;
  };
  membership?: MembershipRuntimeConfig;
}

export interface ClientAppState {
  user?: AuthUserInfo;
  profile: AthleteProfile;
  isDemoData?: boolean;
  connections: {
    icu: { connected: boolean; authType?: 'oauth' | 'api_key'; athleteId?: string; athleteName?: string; connectedAt?: string; lastSyncAt?: string; skippedStravaStubs?: number; lastFetchedCount?: number; zwiftDirectSync?: boolean | null; garminDirectSync?: boolean | null };
    strava: { connected: boolean; athleteId?: string; athleteName?: string; scopes?: string; connectedAt?: string; lastSyncAt?: string };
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
    template: StravaWritebackTemplate;
    payloadHash: string;
    status: 'written' | 'skipped' | 'preview' | 'failed';
    detail: string;
    timestamp: string;
  }>;
  activities: ActivityRecord[];
  activePlan: TrainingPlan | null;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  coachChatToday?: {
    date: string;
    messages: CoachChatMessage[];
    quota: CoachChatQuota;
  };
  nutritionToday?: DailyNutritionDashboard;
  coachMemory?: CoachMemoryProfile;
  coachBrain?: CoachBrainState;
  dismissedFatigueTriggerKeys?: string[];
  activeFatigueDowngrade?: FatigueDowngradeRecord | null;
  dismissedWeeklyReportWeeks?: string[];
  weeklyReportEmailOptOut?: boolean;
  dismissedDailyReportSigs?: string[];
  dailyReportEmailOptOut?: boolean;
  strengthActivities?: StrengthActivityRecord[];
  crossSportActivities?: CrossSportActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  riderPersona?: import('../types').RiderPersonaPreview | null;
  annualVolume?: { count: number; hours: number; distKm: number; elevM: number } | null;
  nutritionGoal?: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
  customFuelPantry?: CustomFuelProduct[];
  customDailySupplements?: import('../types').CustomDailySupplement[];
  syncStatus?: {
    running: boolean;
    providers: Array<'icu' | 'strava'>;
    message: string;
    updatedAt: string;
  };
  orders: Array<{
    orderNo: string;
    sku: string;
    channel: string;
    amountYuan: number;
    status: string;
    createdAt: string;
  }>;
}

export interface StateEnvelope {
  authenticated: boolean;
  user: AuthUserInfo | null;
  state: ClientAppState | null;
}

import { getCurrentLocale } from '../i18n';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const locale = getCurrentLocale();
  const resp = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      'X-Locale': locale,
      ...(init?.body instanceof ArrayBuffer ||
      init?.body instanceof Uint8Array ||
      init?.body instanceof Blob
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const fallbackMsg = locale === 'en' ? `Request failed (${resp.status})` : `请求失败 (${resp.status})`;
    const err = new Error(data.error || fallbackMsg) as Error & {
      status?: number;
      code?: string;
      oauthProvider?: 'icu' | 'strava' | 'both';
    };
    err.status = resp.status;
    if (typeof data.code === 'string') err.code = data.code;
    if (data.oauthProvider === 'icu' || data.oauthProvider === 'strava' || data.oauthProvider === 'both') {
      err.oauthProvider = data.oauthProvider;
    }
    throw err;
  }
  return data as T;
}

export const apiClient = {
  getHealth: () => apiFetch<ServerHealth>('/api/health'),
  getState: () => apiFetch<StateEnvelope>('/api/state'),

  getWorkoutFuelingPlan: (
    payload: {
      workout: Pick<
        Workout,
        'id' | 'name' | 'category' | 'duration_seconds' | 'normalized_power_pct' | 'blocks' | 'chunk'
      >;
      ftp: number;
      weightKg: number;
      pantryItems: CustomFuelProduct[];
      usingDefaultPantry: boolean;
    },
    opts?: { signal?: AbortSignal }
  ) =>
    apiFetch<{ ok: boolean; plan: WorkoutFuelingPlan }>('/api/nutrition/workout-fueling-plan', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    }),

  // ── Auth ──────────────────────────────────────────────
  getMe: () => apiFetch<{ authenticated: boolean; user: AuthUserInfo | null }>('/api/auth/me'),

  register: (payload: { account: string; password: string; nickname?: string; gender?: 'M' | 'F'; weightKg?: number; ftp?: number }) =>
    apiFetch<{ ok: boolean; authenticated: true; user: AuthUserInfo; state: ClientAppState }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { account: string; password: string }) =>
    apiFetch<{ ok: boolean; authenticated: true; user: AuthUserInfo; state: ClientAppState }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loginWithIcuKey: (apiKey: string, athleteId?: string) =>
    apiFetch<{ ok: boolean; authenticated: true; isNewUser?: boolean; user: AuthUserInfo; state: ClientAppState; sync: any }>(
      '/api/auth/icu-key',
      {
        method: 'POST',
        body: JSON.stringify({ apiKey, athleteId }),
      }
    ),

  loginWithLocalDev: () =>
    apiFetch<{ ok: boolean; authenticated: true; isNewUser?: boolean; user: AuthUserInfo; state: ClientAppState; results: any }>(
      '/api/auth/local-dev',
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ),

  setEmailPassword: (payload: { email?: string; password?: string }) =>
    apiFetch<{ ok: boolean; user: AuthUserInfo }>('/api/auth/set-email-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    apiFetch<{ ok: boolean; authenticated: false }>('/api/auth/logout', {
      method: 'POST',
    }),

  // ── Profile & Membership ──────────────────────────────
  updateProfile: (patch: Partial<AthleteProfile>) =>
    apiFetch<{ profile: AthleteProfile }>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  estimateFtp: (days = 42) =>
    apiFetch<{ ok: boolean; report: FtpEstimateReport; syncTargets: FtpSyncTargetsStatus }>(
      `/api/ftp/estimate?days=${days}`
    ),

  syncFtp: (payload: { ftp: number; syncToIcu?: boolean; syncIndoorFtp?: boolean }) =>
    apiFetch<FtpSyncResponse>('/api/ftp/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // ── Today AI Coach, Memory & Progress Compare ─────────
  getCoachMemory: () => apiFetch<{ ok: boolean; coachMemory: CoachMemoryProfile }>('/api/coach/memory'),

  updateCoachMemory: (patch: Partial<CoachMemoryProfile>) =>
    apiFetch<{ ok: boolean; coachMemory: CoachMemoryProfile }>('/api/coach/memory', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  saveWellnessSnapshot: (payload: {
    date: string;
    sleepHours?: number | null;
    hrv?: number | null;
    restingHr?: number | null;
  }) =>
    apiFetch<{ ok: boolean; wellnessRecent: WellnessSnapshot[] }>('/api/coach/wellness', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  syncWellnessFromIcu: () =>
    apiFetch<{
      ok: boolean;
      synced: boolean;
      biometricCount: number;
      wellnessRecent: WellnessSnapshot[];
    }>('/api/coach/wellness/sync', {
      method: 'POST',
      body: '{}',
    }),

  applyCoachOnboardingTakeover: (focus: 'boost_ftp' | 'watts_safe_fat_loss' | 'race_prep' | 'dismiss') =>
    apiFetch<{
      ok: boolean;
      focus: string;
      nutritionGoal?: NutritionGoal;
      customDeficitKcal?: number | null;
      dynamicDeficitProtectQuality?: boolean;
      coachBrain: CoachBrainState;
      nutritionDashboard?: DailyNutritionDashboard;
      recommendedWorkout?: Workout | null;
      recommendedTargetDate?: string;
      replyText?: string;
    }>('/api/coach/onboarding-takeover', {
      method: 'POST',
      body: JSON.stringify({ focus, locale: getCurrentLocale() }),
    }),

  addCoachBrainItem: (
    text: string,
    category?: 'chrono_schedule' | 'health_injury' | 'diet_micronutrient' | 'strength' | 'gear_sensor' | 'preference' | 'goal'
  ) =>
    apiFetch<{ ok: boolean; coachBrain: CoachBrainState; coachMemory?: CoachMemoryProfile }>(
      '/api/coach/brain/item',
      {
        method: 'POST',
        body: JSON.stringify({ text, category, locale: getCurrentLocale() }),
      }
    ),

  deleteCoachBrainItem: (payload: { kind: 'fact' | 'correction' | 'state'; keyOrId: string }) =>
    apiFetch<{ ok: boolean; coachBrain: CoachBrainState; coachMemory?: CoachMemoryProfile }>(
      '/api/coach/brain/item',
      {
        method: 'DELETE',
        body: JSON.stringify(payload),
      }
    ),

  askTodayCoach: (payload: { quickTags: string[]; note: string; availableMin?: number | null }) =>
    apiFetch<{ ok: boolean; recommendation: TodayCoachRecommendation }>('/api/coach/today', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  getCoachChatStatus: (date?: string) =>
    apiFetch<{
      ok: boolean;
      date: string;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
      coachBrain?: CoachBrainState;
    }>(`/api/coach/chat${date ? `?date=${encodeURIComponent(date)}` : ''}`),

  transcribeCoachVoice: (audioBlob: Blob) =>
    apiFetch<{ ok: boolean; text: string; emptySpeech?: boolean }>('/api/coach/transcribe', {
      method: 'POST',
      headers: {
        'Content-Type': audioBlob.type || 'audio/wav',
      },
      body: audioBlob,
    }),

  sendCoachChat: (
    payload: {
      message: string;
      date: string;
      source?: 'chip' | 'input';
      chipId?: string;
      clientTurnId?: string;
      localHour?: number;
    },
    opts?: { signal?: AbortSignal }
  ) =>
    apiFetch<{
      ok: boolean;
      message: CoachChatMessage;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
      loggedMeal?: CoachChatLoggedMeal | null;
      loggedStrength?: CoachChatLoggedStrength | null;
      loggedCrossSport?: CoachChatLoggedCrossSport | null;
      loggedMicronutrients?: CoachChatLoggedMicronutrients | null;
      scheduledCalendar?: CoachChatScheduledCalendar | null;
      scheduledWorkouts?: ScheduledWorkoutItem[];
      nutritionDashboard?: DailyNutritionDashboard | null;
      coachBrain?: CoachBrainState;
      customFuelPantry?: CustomFuelProduct[];
      customDailySupplements?: import('../types').CustomDailySupplement[];
      coachMemory?: CoachMemoryProfile;
      strengthActivities?: StrengthActivityRecord[];
      crossSportActivities?: CrossSportActivityRecord[];
      fuelingPlan?: CoachChatFuelingCardData | null;
      weekPlan?: CoachChatWeekPlanCardData | null;
      rideReview?: CoachChatRideReviewCardData | null;
      profileUpdated?: CoachChatProfileUpdateReceipt | null;
      profile?: AthleteProfile;
      generatedPlanPreview?: CoachChatPlanPreviewCardData | null;
      activePlan?: TrainingPlan | null;
    }>('/api/coach/chat', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    }),

  confirmCoachChatOption: (payload: {
    messageId: string;
    optionId: 'A' | 'B' | 'C';
    date: string;
  }) =>
    apiFetch<{
      ok: boolean;
      fastPath?: 'workout' | 'plan_generate';
      fallbackToChat?: boolean;
      messages?: CoachChatMessage[];
      quota?: CoachChatQuota;
      scheduledCalendar?: CoachChatScheduledCalendar | null;
      scheduledWorkouts?: ScheduledWorkoutItem[];
      nutritionDashboard?: DailyNutritionDashboard | null;
      coachBrain?: CoachBrainState;
      activePlan?: TrainingPlan | null;
      generatedPlanPreview?: CoachChatPlanPreviewCardData | null;
    }>('/api/coach/chat/confirm-option', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  undoCoachChatProfile: (payload: { messageId: string; date: string }) =>
    apiFetch<{
      ok: boolean;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
      profile: AthleteProfile;
      nutritionDashboard?: DailyNutritionDashboard | null;
    }>('/api/coach/chat/undo-profile', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  markFuelingPlanLogged: (payload: { messageId: string; date: string }) =>
    apiFetch<{
      ok: boolean;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
    }>('/api/coach/chat/mark-fueling-logged', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  undoCoachChatMeal: (payload: { messageId: string; mealId: string; date: string }) =>
    apiFetch<{
      ok: boolean;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
      nutritionDashboard?: DailyNutritionDashboard | null;
    }>('/api/coach/chat/undo-meal', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleCoachChatReactionEcho: (payload: { messageId: string; date: string }) =>
    apiFetch<{
      ok: boolean;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
    }>('/api/coach/chat/reaction-echo', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  submitCoachChatFeedback: (payload: {
    messageId: string;
    rating: 'up' | 'down';
    reason?: CoachReplyFeedbackReason;
    dateYmd: string;
  }) =>
    apiFetch<{
      ok: boolean;
      messageId: string;
      userFeedback: CoachReplyFeedback;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
    }>('/api/coach/chat/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  undoCoachChatStrength: (payload: { messageId: string; strengthId: string; date: string }) =>
    apiFetch<{
      ok: boolean;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
      nutritionDashboard?: DailyNutritionDashboard | null;
      strengthActivities?: StrengthActivityRecord[];
    }>('/api/coach/chat/undo-strength', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  undoCoachChatCrossSport: (payload: { messageId: string; crossId: string; date: string }) =>
    apiFetch<{
      ok: boolean;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
      nutritionDashboard?: DailyNutritionDashboard | null;
      crossSportActivities?: CrossSportActivityRecord[];
    }>('/api/coach/chat/undo-cross-sport', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  undoCoachChatMicronutrients: (payload: { messageId: string; ids: string[]; date: string }) =>
    apiFetch<{
      ok: boolean;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
      nutritionDashboard?: DailyNutritionDashboard | null;
    }>('/api/coach/chat/undo-micronutrients', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  undoCoachChatCalendar: (payload: { messageId: string; date: string }) =>
    apiFetch<{
      ok: boolean;
      messages: CoachChatMessage[];
      quota: CoachChatQuota;
      scheduledWorkouts?: ScheduledWorkoutItem[];
      nutritionDashboard?: DailyNutritionDashboard | null;
    }>('/api/coach/chat/undo-calendar', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  applyFatigueDowngrade: (payload: { targetDate?: string; triggerKey?: string; date?: string }) =>
    apiFetch<{
      ok: boolean;
      downgrade: FatigueDowngradeRecord;
      icuSynced: boolean;
      icuError?: string | null;
      scheduledWorkouts: ScheduledWorkoutItem[];
      coachBrain?: CoachBrainState;
    }>('/api/coach/fatigue-downgrade/apply', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  undoFatigueDowngrade: (payload?: { downgradeId?: string; date?: string }) =>
    apiFetch<{
      ok: boolean;
      restoredTitle: string;
      targetDate: string;
      icuSynced: boolean;
      icuError?: string | null;
      scheduledWorkouts: ScheduledWorkoutItem[];
      coachBrain?: CoachBrainState;
    }>('/api/coach/fatigue-downgrade/undo', {
      method: 'POST',
      body: JSON.stringify({ ...(payload || {}), locale: getCurrentLocale() }),
    }),

  dismissFatigueDowngrade: (payload: { triggerKey: string }) =>
    apiFetch<{
      ok: boolean;
      dismissedFatigueTriggerKeys: string[];
    }>('/api/coach/fatigue-downgrade/dismiss', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleNutritionMicronutrient: (payload: {
    date: string;
    key: MicronutrientKey;
    label?: string;
    amountText?: string;
    timing?: MicronutrientLogEntry['timing'];
    extraKj?: number;
    extraMin?: number;
    includePlanned?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      added: boolean;
      dashboard: DailyNutritionDashboard;
      coachBrain?: CoachBrainState;
    }>('/api/nutrition/micronutrients/toggle', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  copyYesterdayMicronutrients: (payload: {
    date: string;
    extraKj?: number;
    extraMin?: number;
    includePlanned?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      copiedCount: number;
      dashboard: DailyNutritionDashboard;
    }>('/api/nutrition/micronutrients/copy-yesterday', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  logCalendarStrength: (payload: {
    date: string;
    focus: StrengthActivityRecord['focus'];
    durationMin: number;
    name?: string;
    feel?: 'easy' | 'normal' | 'sore' | null;
    rpe?: number | null;
  }) =>
    apiFetch<{
      ok: boolean;
      strength: StrengthActivityRecord;
      bonusKcal: number;
      bonusProteinG: number;
      strengthActivities: StrengthActivityRecord[];
      nutritionDashboard?: DailyNutritionDashboard | null;
      coachBrain?: CoachBrainState;
    }>('/api/calendar/strength', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  deleteCalendarStrength: (strengthId: string) =>
    apiFetch<{ ok: boolean; strengthActivities: StrengthActivityRecord[] }>(
      `/api/calendar/strength/${encodeURIComponent(strengthId)}`,
      { method: 'DELETE' }
    ),

  getProgressCompare: (preset: '1m_vs_prev1m' | '3m_vs_prev3m' | '3m_vs_6m_ago' = '1m_vs_prev1m') =>
    apiFetch<{ ok: boolean; report: ProgressCompareReport }>(
      `/api/progress/compare?preset=${encodeURIComponent(preset)}`
    ),

  getNutritionGapFill: (payload: {
    date: string;
    extraKj?: number;
    extraMin?: number;
    includePlanned?: boolean;
    localHour?: number;
    localMinute?: number;
  }) =>
    apiFetch<{ ok: boolean; plan: NutritionGapFillPlan }>('/api/nutrition/gap-fill', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRaceCarbLoadPlan: (durationMin = 90, gelCarbG = 30) =>
    apiFetch<{ ok: boolean; plan: RaceCarbLoadPlan }>(
      `/api/nutrition/race-carb?durationMin=${durationMin}&gelCarbG=${gelCarbG}`
    ),

  redeemCode: (code: string) =>
    apiFetch<{
      ok: boolean;
      sku?: 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year';
      label: string;
      days?: number;
      extended?: boolean;
      proExpiresAt?: string;
      profile: AthleteProfile;
    }>('/api/membership/redeem', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  domesticPay: (sku: 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year', channel: 'alipay_f2f' | 'wechat_native', confirmMockPay = true) =>
    apiFetch<{ ok: boolean; message: string; profile: AthleteProfile; order: any }>('/api/membership/domestic-pay', {
      method: 'POST',
      body: JSON.stringify({ sku, channel, confirmMockPay }),
    }),

  createWechatNativeOrder: (
    sku: 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year',
    forceNew = false
  ) =>
    apiFetch<{
      ok: boolean;
      reused?: boolean;
      orderNo: string;
      sku: 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year';
      label: string;
      days: number;
      amountYuan: number;
      amountFen: number;
      codeUrl: string;
      expiresAt: string;
    }>('/api/membership/wechat-pay/native', {
      method: 'POST',
      body: JSON.stringify({ sku, forceNew }),
    }),

  getWechatPayOrderStatus: (orderNo: string, force = false) =>
    apiFetch<{
      ok: boolean;
      status: 'pending' | 'paid' | 'closed' | 'expired';
      extended?: boolean;
      proExpiresAt?: string | null;
      profile?: AthleteProfile;
      order: {
        orderNo: string;
        sku: 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year';
        label: string;
        days?: number;
        amountYuan: number;
        paidAt?: string;
        expiresAt?: string;
      };
    }>(`/api/membership/wechat-pay/order/${encodeURIComponent(orderNo)}${force ? '?force=1' : ''}`),

  resetToFree: () =>
    apiFetch<{ ok: boolean; profile: AthleteProfile }>('/api/membership/reset-free', {
      method: 'POST',
    }),

  // ── Activities, Calendar, Radar & Race Plans ──────────
  uploadFitFile: async (
    file: File | { name: string; bytes: Uint8Array },
    opts?: { skipBenchmark?: boolean; batch?: boolean }
  ) => {
    const body = file instanceof File ? await file.arrayBuffer() : (file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength) as ArrayBuffer);
    const tzEastMin = -new Date().getTimezoneOffset();
    const params = new URLSearchParams();
    if (opts?.skipBenchmark) params.set('skipBenchmark', '1');
    if (opts?.batch) params.set('batch', '1');
    const qs = params.toString() ? `?${params.toString()}` : '';
    return apiFetch<{
      ok: boolean;
      activity?: ActivityRecord;
      hasPower?: boolean;
      skipped?: boolean;
      skipReason?: 'fit_too_short' | 'fit_non_activity' | 'fit_non_cycling';
      skipMessage?: string;
      duplicate?: boolean;
      added?: number;
      updated?: number;
      skippedDuplicates?: number;
      totalReal?: number;
    }>(`/api/activities/upload-fit${qs}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
        'X-Timezone-Offset-East': String(Number.isFinite(tzEastMin) ? tzEastMin : 480),
      },
      body,
    });
  },

  refreshEmpiricalBenchmark: () =>
    apiFetch<{ ok: boolean }>('/api/activities/refresh-benchmark', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getCalendarRange: (from: string, to: string) =>
    apiFetch<{ ok: boolean; calendar: CalendarRangePayload }>(
      `/api/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    ),

  scheduleCalendarItem: (payload: {
    date: string;
    source?: ScheduledWorkoutSource;
    workout?: Workout;
    workoutId?: string;
    title?: string;
    notes?: string;
    syncIcu?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      item: ScheduledWorkoutItem;
      deduplicated?: boolean;
      icuSynced?: boolean;
      icuError?: string;
      existingEventId?: string;
      scheduledWorkouts: ScheduledWorkoutItem[];
    }>(
      '/api/calendar/items',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  updateCalendarItem: (
    itemId: string,
    patch: {
      date?: string;
      title?: string;
      notes?: string;
      status?: 'planned' | 'completed' | 'skipped';
      completedActivityId?: string | null;
      icuSyncedWorkoutId?: string;
      lastExportedFormat?: 'fit' | 'zwo' | 'mrc' | 'erg';
      skipIcu?: boolean;
    }
  ) =>
    apiFetch<{
      ok: boolean;
      item: ScheduledWorkoutItem;
      deduplicated?: boolean;
      icuSynced?: boolean;
      icuError?: string;
      existingEventId?: string;
      scheduledWorkouts: ScheduledWorkoutItem[];
    }>(
      `/api/calendar/items/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteCalendarItem: (itemId: string, opts?: { skipIcu?: boolean }) =>
    apiFetch<{
      ok: boolean;
      removedItem?: ScheduledWorkoutItem;
      icuConnected?: boolean;
      icuDeleted?: boolean;
      icuAlreadyMissing?: boolean;
      icuError?: string;
      scheduledWorkouts: ScheduledWorkoutItem[];
    }>(
      `/api/calendar/items/${encodeURIComponent(itemId)}${opts?.skipIcu ? '?skipIcu=1' : ''}`,
      {
        method: 'DELETE',
      }
    ),

  importIcuCalendar: (from?: string, to?: string) =>
    apiFetch<{
      ok: boolean;
      sync: {
        from: string;
        to: string;
        fetchedRaw: number;
        importedCount: number;
        added: number;
        updated: number;
        linked: number;
        removed: number;
        skippedExisting: number;
      };
      scheduledWorkouts: ScheduledWorkoutItem[];
    }>('/api/calendar/import-icu', {
      method: 'POST',
      body: JSON.stringify({ from, to }),
    }),

  clearFuturePlannedCalendar: (payload?: { from?: string; syncIcu?: boolean }) =>
    apiFetch<{
      ok: boolean;
      removedItems: ScheduledWorkoutItem[];
      removedCount: number;
      icuConnected?: boolean;
      icuDeletedCount?: number;
      icuError?: string;
      scheduledWorkouts: ScheduledWorkoutItem[];
    }>('/api/calendar/clear-future-planned', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  restoreCalendarPlanned: (payload: { items: ScheduledWorkoutItem[]; syncIcu?: boolean }) =>
    apiFetch<{
      ok: boolean;
      restoredCount: number;
      icuSyncedCount?: number;
      scheduledWorkouts: ScheduledWorkoutItem[];
    }>('/api/calendar/restore-planned', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  checkinActivityFeel: (payload: {
    activityId: string;
    subjectiveFeel?: 'fresh' | 'normal' | 'heavy' | null;
    rpe?: number | null;
  }) =>
    apiFetch<{
      ok: boolean;
      activity: ActivityRecord;
      coachBrain?: CoachBrainState;
      coachingEcho: string;
    }>('/api/activities/checkin', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  getActivityDetail: (activityId: string, forceRefresh = false) =>
    apiFetch<{ ok: boolean; activity: ActivityRecord; fetchedFromProvider: boolean }>('/api/activities/detail', {
      method: 'POST',
      body: JSON.stringify({ activityId, forceRefresh }),
    }),

  getActivityAiReview: (activityId: string, force = false) =>
    apiFetch<{ ok: boolean; activity: ActivityRecord; review: string; cached: boolean }>('/api/activities/ai-review', {
      method: 'POST',
      body: JSON.stringify({ activityId, force, locale: getCurrentLocale() }),
    }),

  getHexagonReport: (cohort: {
    gender: 'ALL' | 'M' | 'F';
    weightBand: 'ALL' | '<55' | '55-65' | '65-75' | '75+';
    ageGroup: 'ALL' | '18-29' | '30-39' | '40-49' | '50+';
    province: string;
  }, withAiAdvice = false) =>
    apiFetch<{ report: HexagonReport; aiAdvice?: string; aiModel?: string }>('/api/hexagon/report', {
      method: 'POST',
      body: JSON.stringify({ cohort, withAiAdvice, locale: getCurrentLocale() }),
    }),

  getTrainingAudit30d: () =>
    apiFetch<{ ok: boolean; audit: TrainingAudit30d }>('/api/plan/training-audit'),

  chatForPlan: (payload: {
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    currentInput: Partial<RacePlanInput>;
  }) =>
    apiFetch<{
      ok: boolean;
      audit?: TrainingAudit30d;
      reply: string;
      extractedPatch: Partial<RacePlanInput>;
      patchSummary: string[];
      suggestedReplies?: string[];
      stage?: 'diagnose_and_align' | 'blueprint_ready';
      readyToGenerate: boolean;
      recommendGpxUpload?: boolean;
      structuredCard?: CoachStructuredCard | null;
    }>('/api/plan/chat', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  generatePlan: (input: RacePlanInput, withAiBrief = true) =>
    apiFetch<{ plan: TrainingPlan }>('/api/plan/generate', {
      method: 'POST',
      body: JSON.stringify({ input, withAiBrief, locale: getCurrentLocale() }),
    }),

  generatePlanBrief: (planId?: string, force = false) =>
    apiFetch<{
      ok: boolean;
      plan: TrainingPlan;
      aiCoachBrief: string;
      aiModelUsed?: string;
      cached?: boolean;
      stale?: boolean;
    }>('/api/plan/brief', {
      method: 'POST',
      body: JSON.stringify({ planId, force, locale: getCurrentLocale() }),
    }),

  getGpxRecommendations: (gpxProfile: GpxRouteProfile) =>
    apiFetch<{ ok: boolean; recommendations: GpxSpecialtyRecommendation[] }>(
      '/api/plan/gpx-recommendations',
      {
        method: 'POST',
        body: JSON.stringify({ gpxProfile, locale: getCurrentLocale() }),
      }
    ),

  revisePlanWithAi: (payload: { feedback: string; selectedWeek?: number }) =>
    apiFetch<PlanRevisionResponse>('/api/plan/revise', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  applyPlanDayAction: (payload: { date: string; action: PlanDayQuickAction }) =>
    apiFetch<{
      ok: boolean;
      plan: TrainingPlan;
      summary: string;
      previousDaySnapshot?: NonNullable<PlanDayItem['preReplacementSnapshot']> | null;
      icuDeleted?: boolean;
      icuSynced?: boolean;
      icuWarning?: string;
    }>('/api/plan/day-action', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  restorePlanDay: (payload: {
    date: string;
    snapshot: NonNullable<PlanDayItem['preReplacementSnapshot']>;
  }) =>
    apiFetch<{
      ok: boolean;
      plan: TrainingPlan;
      restoredTitle: string;
      icuSynced?: boolean;
      icuWarning?: string;
    }>('/api/plan/restore-day', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  applyPlanReplacement: () =>
    apiFetch<{ ok: boolean; plan: TrainingPlan; icuSynced?: boolean; icuWarning?: string }>(
      '/api/plan/apply-replacement',
      {
        method: 'POST',
      }
    ),

  undoPlanReplacement: () =>
    apiFetch<{
      ok: boolean;
      plan: TrainingPlan;
      restoredTitle: string;
      targetDate: string;
      icuSynced?: boolean;
      icuWarning?: string;
    }>('/api/plan/undo-replacement', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  dismissPlanReplacement: () =>
    apiFetch<{ ok: boolean; plan: TrainingPlan }>('/api/plan/dismiss-replacement', {
      method: 'POST',
    }),

  applyPlanToCalendar: (pushFirstWeekToIcu = false) =>
    apiFetch<{
      ok: boolean;
      plan: TrainingPlan;
      icuPushedCount?: number;
      icuPushWarning?: string;
    }>('/api/plan/apply-to-calendar', {
      method: 'POST',
      body: JSON.stringify({ pushFirstWeekToIcu }),
    }),

  unapplyPlanFromCalendar: () =>
    apiFetch<{ ok: boolean; plan: TrainingPlan; icuRemovedCount?: number; icuWarning?: string }>(
      '/api/plan/unapply-from-calendar',
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ),

  // ── In-App Nutrition Tracker & AI Coach ───────────────
  getNutritionDay: (date: string, extraKj = 0, extraMin = 0, includePlanned = false) =>
    apiFetch<{ dashboard: DailyNutritionDashboard }>(
      `/api/nutrition/day?date=${encodeURIComponent(date)}&extraKj=${extraKj}&extraMin=${extraMin}${
        includePlanned ? '&includePlanned=1' : ''
      }`
    ),

  updateNutritionGoal: (payload: {
    goal: NutritionGoal;
    customDeficitKcal?: number | null;
    dynamicDeficitProtectQuality?: boolean;
    date: string;
    extraKj?: number;
    extraMin?: number;
    includePlanned?: boolean;
  }) =>
    apiFetch<{ ok: boolean; dashboard: DailyNutritionDashboard }>('/api/nutrition/goal', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  logNutritionMeal: (payload: {
    date: string;
    slot: MealSlot;
    rawText: string;
    structuredItems?: FoodItemEstimate[];
    aiNote?: string;
    extraKj?: number;
    extraMin?: number;
    includePlanned?: boolean;
  }) =>
    apiFetch<{ ok: boolean; meal: MealLogEntry; dashboard: DailyNutritionDashboard }>('/api/nutrition/meals', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteNutritionMeal: (payload: {
    date: string;
    mealId: string;
    extraKj?: number;
    extraMin?: number;
    includePlanned?: boolean;
  }) =>
    apiFetch<{ ok: boolean; dashboard: DailyNutritionDashboard }>('/api/nutrition/meals', {
      method: 'DELETE',
      body: JSON.stringify(payload),
    }),

  getNutritionAiAdvice: (payload: {
    date: string;
    question?: string;
    extraKj?: number;
    extraMin?: number;
    includePlanned?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      advice: string;
      dashboard: DailyNutritionDashboard;
      memorySavedSummaries?: string[];
      customFuelPantry?: CustomFuelProduct[];
  customDailySupplements?: import('../types').CustomDailySupplement[];
      coachBrain?: CoachBrainState;
    }>('/api/nutrition/ai-advice', {
      method: 'POST',
      body: JSON.stringify({ ...payload, locale: getCurrentLocale() }),
    }),

  getCustomFoods: () => apiFetch<{ customFoods: CustomFoodItem[] }>('/api/nutrition/custom-foods'),

  saveCustomFood: (payload: {
    id?: string;
    name: string;
    unit: string;
    kcal: number;
    carbG: number;
    proteinG: number;
    fatG: number;
    linkedMicronutrients?: Array<{ key: MicronutrientKey; amountText?: string }>;
  }) =>
    apiFetch<{ ok: boolean; customFoods: CustomFoodItem[] }>('/api/nutrition/custom-foods', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteCustomFood: (foodId: string) =>
    apiFetch<{ ok: boolean; customFoods: CustomFoodItem[] }>('/api/nutrition/custom-foods', {
      method: 'DELETE',
      body: JSON.stringify({ foodId }),
    }),

  saveFuelPantry: (items: CustomFuelProduct[]) =>
    apiFetch<{ ok: boolean; customFuelPantry: CustomFuelProduct[]; coachBrain?: CoachBrainState }>(
      '/api/nutrition/fuel-pantry',
      {
        method: 'PUT',
        body: JSON.stringify({ items }),
      }
    ),

  saveDailySupplements: (payload: {
    items: import('../types').CustomDailySupplement[];
    date?: string;
    extraKj?: number;
    extraMin?: number;
    includePlanned?: boolean;
  }) =>
    apiFetch<{
      ok: boolean;
      customDailySupplements: import('../types').CustomDailySupplement[];
      dashboard: DailyNutritionDashboard;
      coachBrain?: CoachBrainState;
    }>('/api/nutrition/daily-supplements', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // ── Platform Connections & Sync ───────────────────────
  syncWorkoutToIcu: (workout: Workout, date: string, confirmed: boolean, existingEventId?: string) =>
    apiFetch<{ ok: boolean; event: any; verification: any }>('/api/icu/sync-workout', {
      method: 'POST',
      body: JSON.stringify({
        workout,
        date,
        confirmed,
        ...(existingEventId ? { existingEventId } : {}),
      }),
    }),

  syncNoteToIcu: (note: NutritionDayPlan, confirmed: boolean) =>
    apiFetch<{ ok: boolean; event: any; workoutsUnchanged: boolean }>('/api/icu/sync-note', {
      method: 'POST',
      body: JSON.stringify({ note, confirmed }),
    }),

  connectIcuKey: (apiKey: string, athleteId?: string) =>
    apiFetch<{ ok: boolean; athleteId: string; athleteName: string; ftp: number; weightKg: number; sync: any }>(
      '/api/icu/connect-key',
      { method: 'POST', body: JSON.stringify({ apiKey, athleteId }) }
    ),

  syncIcuActivities: (days?: number) =>
    apiFetch<{ ok: boolean; sync: any }>('/api/sync/icu', {
      method: 'POST',
      body: JSON.stringify(days !== undefined ? { days } : {}),
    }),

  syncStravaActivities: (days?: number) =>
    apiFetch<{ ok: boolean; sync: any }>('/api/sync/strava', {
      method: 'POST',
      body: JSON.stringify(days !== undefined ? { days } : {}),
    }),

  syncAutoDiff: () =>
    apiFetch<{
      ok: boolean;
      ran: boolean;
      addedRides: number;
      wellnessCount: number;
      icuDays?: number;
      stravaDays?: number;
    }>('/api/sync/auto-diff', {
      method: 'POST',
      body: '{}',
    }),

  syncLocalDevCredentials: () =>
    apiFetch<{ ok: boolean; results: any }>('/api/sync/local-dev', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  disconnectIcu: () => apiFetch<{ ok: boolean }>('/api/icu/disconnect', { method: 'POST' }),
  disconnectStrava: () => apiFetch<{ ok: boolean }>('/api/strava/disconnect', { method: 'POST' }),

  updateWritebackSettings: (patch: Partial<StravaWritebackSettings>) =>
    apiFetch<{ ok: boolean; settings: StravaWritebackSettings }>('/api/strava/writeback/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  previewStravaWriteback: (
    activityId: string,
    existingDescription?: string,
    settingsOverride?: Partial<StravaWritebackSettings>
  ) =>
    apiFetch<{
      ok: boolean;
      mode: string;
      blockText: string;
      mergedDescription: string;
      changed: boolean;
      skippedReason?: string;
      payloadHash: string;
      aiOneLiner?: string;
      sourceUserNote?: string;
      fetchedFromStrava?: boolean;
      hasExistingReportOnStrava?: boolean;
    }>('/api/strava/writeback/preview', {
      method: 'POST',
      body: JSON.stringify({
        activityId,
        locale: getCurrentLocale(),
        ...(existingDescription !== undefined ? { existingDescription } : {}),
        ...(settingsOverride ? { settingsOverride } : {}),
      }),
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
      body: JSON.stringify({ activityId, existingDescription, forceRewrite, locale: getCurrentLocale() }),
    }),

  // ── Periodic Reviews & Weekly / Daily Report Push ─────────────
  getWeeklyReportBanner: () =>
    apiFetch<{
      ok: boolean;
      banner: WeeklyReportBannerInfo | null;
      dailyBanner?: DailyReportBannerInfo | null;
    }>('/api/reports/banner'),

  getPeriodicReview: (params: {
    period: PeriodicReviewPeriod;
    date?: string;
    week?: string;
    month?: string;
    year?: number;
  }) => {
    const qs = new URLSearchParams({ period: params.period });
    if (params.date) qs.set('date', params.date);
    if (params.week) qs.set('week', params.week);
    if (params.month) qs.set('month', params.month);
    if (params.year) qs.set('year', String(params.year));
    return apiFetch<{
      ok: boolean;
      period: PeriodicReviewPeriod;
      banner: WeeklyReportBannerInfo | null;
      dailyBanner?: DailyReportBannerInfo | null;
      emailPrefs: WeeklyEmailPrefsPayload;
      daily?: DailyReviewPayload;
      weekly?: WeeklyReviewPayload;
      monthly?: MonthlyReviewPayload;
      yearly?: YearlyReviewPayload;
    }>(`/api/reports/review?${qs.toString()}`);
  },

  dismissDailyReport: (dailySig: string, action: 'open' | 'close') =>
    apiFetch<{ ok: boolean; dismissedDailyReportSigs: string[] }>('/api/reports/daily/dismiss', {
      method: 'POST',
      body: JSON.stringify({ dailySig, action }),
    }),

  dismissWeeklyReport: (weekKey: string, action: 'open' | 'close') =>
    apiFetch<{ ok: boolean; dismissedWeeklyReportWeeks: string[] }>('/api/reports/weekly/dismiss', {
      method: 'POST',
      body: JSON.stringify({ weekKey, action }),
    }),

  updateWeeklyReportPreferences: (payload: {
    emailEnabled?: boolean;
    dailyEnabled?: boolean;
    email?: string;
  }) =>
    apiFetch<{ ok: boolean; emailPrefs: WeeklyEmailPrefsPayload; user: AuthUserInfo }>(
      '/api/reports/weekly/preferences',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  sendTestWeeklyReport: (weekKey?: string) =>
    apiFetch<{
      ok: boolean;
      weekKey?: string;
      provider?: 'resend' | 'smtp';
      emailMasked?: string;
      error?: string;
      code?: string;
    }>('/api/reports/weekly/send-test', {
      method: 'POST',
      body: JSON.stringify(weekKey ? { weekKey } : {}),
    }),
};
