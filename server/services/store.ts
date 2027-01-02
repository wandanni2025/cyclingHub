/**
 * Multi-user isolated JSON datastore for CyclingHub BFF (server/data/users-db.json, gitignored).
 * - Strict per-user isolation: every user has their own profile, encrypted OAuth/API tokens,
 *   activities, Strava auto-summary preferences, training plan, and payment orders.
 * - Unauthenticated visitors NEVER receive any personal profile, FTP, weight, or ride records.
 * - Anonymized cross-user `empiricalPool` stores ONLY non-Strava benchmark metrics (hashed userId).
 * - Clean repository surface so swapping to PostgreSQL in production is 1:1.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ActivityRecord,
  AthleteProfile,
  CoachBrainState,
  CoachChatMessage,
  CoachMemoryProfile,
  CustomFoodItem,
  CustomDailySupplement,
  CustomFuelProduct,
  FatigueDowngradeRecord,
  MealLogEntry,
  MicronutrientKey,
  MicronutrientLogEntry,
  NutritionGoal,
  OriginProvider,
  RiderPersonaPreview,
  ScheduledWorkoutItem,
  StimulusClass,
  StravaWritebackSettings,
  StravaWritebackTemplate,
  StrengthActivityRecord,
  CrossSportActivityRecord,
  TrainingPlan,
  WellnessSnapshot,
  Workout,
} from '../../src/types.ts';
import { evaluateDynamicAdjustmentAlert, healWorkoutObject } from '../engines/racePlanEngine.ts';
import { buildHexagonReport } from '../engines/hexagonBenchmark.ts';
import { healScheduledWorkoutTitleBlockMismatch } from '../coach/calendarOps.ts';
import { getActiveDayCoachMessages, resolveCoachChatQuota } from '../engines/coachChat.ts';
import { ensureCoachBrain, healCoachBrainAndMemory } from '../coach/brain/memoryBus.ts';
import { calculateDailyNutrition, healLegacyFallbackNutritionLogs } from '../engines/nutrition.ts';
import { enrichPlanWithCoachNotes } from '../../src/utils/coachWorkoutNotes.ts';
import {
  reconcileScheduledWorkoutsWithActivities,
  type ReconcileScheduledWorkoutsResult,
} from '../../src/utils/workoutCompletionMatch.ts';
import {
  dedupeScheduledWorkouts,
  findMatchingScheduledWorkoutIndex,
  mergeScheduledWorkoutPair,
} from '../../src/utils/scheduledWorkoutDedup.ts';
import type { BenchmarkSample } from '../engines/hexagonBenchmark.ts';
import { encryptSecret, decryptSecret } from './tokenVault.ts';
import {
  generateSessionToken,
  hashSessionToken,
  maskAccount,
  SESSION_TTL_SECONDS,
} from './auth.ts';
import {
  closeActiveSqliteEngine,
  getSqliteEngine,
  type SqliteSyncHint,
} from './sqliteStore.ts';
import { trackServerEvent } from './analytics.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function getDataDir(): string {
  return process.env.DATA_DIR || path.resolve(__dirname, '..', 'data');
}
function getLegacyJsonDbFile(): string {
  return path.join(getDataDir(), 'users-db.json');
}
export function getSqliteDbFilePath(): string {
  return path.join(getDataDir(), 'cycling-hub.sqlite');
}

export function readFuelingPlanCache(cacheKey: string): string | null {
  try {
    return getSqliteEngine(path.resolve(getDataDir())).getFuelingPlanCache(cacheKey);
  } catch {
    return null;
  }
}

export function writeFuelingPlanCache(cacheKey: string, payloadJson: string, maxRows = 3000): void {
  try {
    getSqliteEngine(path.resolve(getDataDir())).setFuelingPlanCache(cacheKey, payloadJson, maxRows);
  } catch {
    // non-fatal cache write error
  }
}

export function readMealParseCache(cacheKey: string): string | null {
  try {
    return getSqliteEngine(path.resolve(getDataDir())).getMealParseCache(cacheKey);
  } catch {
    return null;
  }
}

export function writeMealParseCache(cacheKey: string, payloadJson: string, maxRows = 5000): void {
  try {
    getSqliteEngine(path.resolve(getDataDir())).setMealParseCache(cacheKey, payloadJson, maxRows);
  } catch {
    // non-fatal cache write error
  }
}

export interface StoredConnection {
  provider: 'icu' | 'strava';
  connected: boolean;
  authType?: 'oauth' | 'api_key';
  athleteId?: string;
  athleteName?: string;
  scopes?: string;
  encryptedAccessToken?: string;
  encryptedRefreshToken?: string;
  expiresAt?: number;
  connectedAt?: string;
  lastSyncAt?: string;
  skippedStravaStubs?: number;
  lastFetchedCount?: number;
  zwiftDirectSync?: boolean | null;
  garminDirectSync?: boolean | null;
}

export interface WritebackLogEntry {
  id: string;
  activityId: string;
  activityName: string;
  stravaActivityId?: string;
  template: StravaWritebackTemplate;
  payloadHash: string;
  status: 'written' | 'skipped' | 'preview' | 'failed';
  detail: string;
  timestamp: string;
}

export interface DomesticPaymentOrder {
  orderNo: string;
  sku: 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year';
  channel: 'alipay_f2f' | 'wechat_native' | 'redeem' | 'mbd_redeem';
  amountYuan: number;
  status: 'pending' | 'paid' | 'closed' | 'expired';
  createdAt: string;
  paidAt?: string;
  transactionId?: string;
}

export interface UserTenantState {
  profile: AthleteProfile;
  connections: Record<'icu' | 'strava', StoredConnection>;
  stravaWritebackSettings: StravaWritebackSettings;
  stravaRateLimit: {
    shortUsage: number;
    shortLimit: number;
    dailyUsage: number;
    dailyLimit: number;
    updatedAt: string;
  };
  writebackLogs: WritebackLogEntry[];
  activities: ActivityRecord[];
  activePlan: TrainingPlan | null;
  scheduledWorkouts: ScheduledWorkoutItem[];
  nutritionGoal: NutritionGoal;
  customDeficitKcal?: number | null;
  /** Default true: protects quality workout days at 0 deficit while concentrating fat loss on rest/easy days */
  dynamicDeficitProtectQuality?: boolean;
  nutritionLogs: Record<string, MealLogEntry[]>;
  mealParseQuota?: {
    date: string;
    usedToday: number;
  };
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
  customFoods?: CustomFoodItem[];
  customDailySupplements?: CustomDailySupplement[];
  customFuelPantry?: CustomFuelProduct[];
  coachMemory?: CoachMemoryProfile;
  coachBrain?: CoachBrainState;
  dismissedFatigueTriggerKeys?: string[];
  activeFatigueDowngrade?: FatigueDowngradeRecord | null;
  dismissedWeeklyReportWeeks?: string[];
  sentWeeklyReportWeeks?: string[];
  weeklyReportEmailOptOut?: boolean;
  weeklyReportTestSentAt?: number[];
  dismissedDailyReportSigs?: string[];
  lastSentDailyReportSig?: string;
  dailyReportEmailOptOut?: boolean;
  strengthActivities?: StrengthActivityRecord[];
  crossSportActivities?: CrossSportActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  coachChat?: {
    date: string;
    turnsUsedToday: number;
    totalTurnsUsed?: number;
    messages: CoachChatMessage[];
    historyByDate?: Record<string, CoachChatMessage[]>;
  };
  orders: DomesticPaymentOrder[];
  usedRedeemCodes: string[];
}

export interface StoredUserAccount {
  id: string;
  account: string; // primary display/index account (normalized email if known, else icu:<id> / strava:<id>)
  accountKind: 'phone' | 'email' | 'icu' | 'strava';
  email?: string; // normalized email (populated from registration OR Intervals.icu profile)
  passwordHash?: string;
  createdAt: string;
  state: UserTenantState;
}

export interface SessionRecord {
  userId: string;
  createdAt: string;
  expiresAt: number; // epoch ms
}

export interface SmsOtpRecord {
  code: string;
  expiresAt: number;
  sentAt: number;
  attempts: number;
}

export interface MultiUserDb {
  version: 2;
  users: Record<string, StoredUserAccount>;
  accountIndex: Record<string, string>; // normalized account -> userId
  sessions: Record<string, SessionRecord>; // sha256(token) -> SessionRecord
  smsCodes: Record<string, SmsOtpRecord>; // phone -> SmsOtpRecord
  empiricalPool: BenchmarkSample[]; // anonymized non-Strava cross-user samples
}

function defaultUserTenantState(
  userId: string,
  opts?: { nickname?: string; gender?: 'M' | 'F'; weightKg?: number; ftp?: number; province?: string }
): UserTenantState {
  return {
    profile: {
      id: userId,
      nickname: opts?.nickname?.trim() || '骑行者',
      gender: opts?.gender || 'M',
      ageGroup: '30-39',
      weightKg: opts?.weightKg && opts.weightKg >= 35 ? opts.weightKg : 65,
      province: opts?.province || '浙江',
      ftp: opts?.ftp && opts.ftp >= 80 ? opts.ftp : 200,
      membership: 'free',
      proExpiresAt: null,
    },
    connections: {
      icu: { provider: 'icu', connected: false },
      strava: { provider: 'strava', connected: false },
    },
    stravaWritebackSettings: {
      enabled: false,
      template: 'compact',
      position: 'append',
      onlyCycling: true,
      includeSignature: true,
      includeShareLink: true,
    },
    stravaRateLimit: {
      shortUsage: 0,
      shortLimit: 100,
      dailyUsage: 0,
      dailyLimit: 1000,
      updatedAt: new Date().toISOString(),
    },
    writebackLogs: [],
    activities: [], // Clean empty state until the user connects a real data source or uploads .FIT
    activePlan: null,
    scheduledWorkouts: [],
    nutritionGoal: 'maintain',
    customDeficitKcal: null,
    nutritionLogs: {},
    customFoods: [],
    coachMemory: getDefaultCoachMemory(),
    orders: [],
    usedRedeemCodes: [],
  };
}

function emptyDb(): MultiUserDb {
  return {
    version: 2,
    users: {},
    accountIndex: {},
    sessions: {},
    smsCodes: {},
    empiricalPool: [],
  };
}

const VALID_ORIGINS = new Set<OriginProvider>([
  'icu_garmin',
  'icu_coros',
  'icu_wahoo',
  'icu_zwift',
  'fit_upload',
  'direct_api',
  'strava',
  'demo_seed',
]);

const VALID_STIMULUS = new Set<StimulusClass>([
  'recovery',
  'endurance',
  'tempo_threshold',
  'vo2_climb',
  'race_stochastic',
  'mixed_quality',
]);

function toFiniteNonNeg(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Validates and normalizes an ActivityRecord, dropping corrupted `{}` entries
 * (e.g., serialized unresolved Promises from legacy FIT upload errors).
 */
export function sanitizeActivityRecord(raw: unknown): ActivityRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const a = raw as Record<string, any>;
  if (typeof a.id !== 'string' || !a.id.trim()) return null;
  if (typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(a.date)) return null;

  const date = a.date.slice(0, 10);
  const originProvider: OriginProvider = VALID_ORIGINS.has(a.originProvider)
    ? a.originProvider
    : 'fit_upload';
  const stimulusClass: StimulusClass = VALID_STIMULUS.has(a.stimulusClass)
    ? a.stimulusClass
    : 'endurance';

  return {
    ...(a as ActivityRecord),
    id: a.id.trim(),
    name: typeof a.name === 'string' && a.name.trim() ? a.name : `骑行 (${date})`,
    date,
    sportType: a.sportType === 'VirtualRide' ? 'VirtualRide' : 'Ride',
    originProvider,
    isStravaDerived: Boolean(a.isStravaDerived),
    movingSec: Math.round(toFiniteNonNeg(a.movingSec, 0)),
    distanceKm: toFiniteNonNeg(a.distanceKm, 0),
    elevationM: Math.round(toFiniteNonNeg(a.elevationM, 0)),
    avgWatts: toFiniteNonNeg(a.avgWatts, 0),
    npWatts: toFiniteNonNeg(a.npWatts, 0),
    intensityFactor: toFiniteNonNeg(a.intensityFactor, 0),
    tss: toFiniteNonNeg(a.tss, 0),
    workKj: Math.round(toFiniteNonNeg(a.workKj, 0)),
    avgHr: typeof a.avgHr === 'number' && Number.isFinite(a.avgHr) ? a.avgHr : null,
    decouplingPct:
      typeof a.decouplingPct === 'number' && Number.isFinite(a.decouplingPct)
        ? a.decouplingPct
        : null,
    cpWindows:
      a.cpWindows && typeof a.cpWindows === 'object' && !Array.isArray(a.cpWindows)
        ? a.cpWindows
        : {},
    workBlocks: Array.isArray(a.workBlocks)
      ? a.workBlocks.filter((b: unknown) => Boolean(b && typeof b === 'object'))
      : [],
    stimulusClass,
    countsAsQuality: Boolean(a.countsAsQuality),
  };
}

let cachedDb: MultiUserDb | null = null;
let cachedDbDir: string | null = null;

export function resetMultiUserDbCache(): void {
  cachedDb = null;
  cachedDbDir = null;
  closeActiveSqliteEngine();
}

function healLoadedMultiUserDb(loaded: MultiUserDb): number {
  let healedCorruptRecords = 0;
  for (const user of Object.values(loaded.users)) {
    if (!user?.state) continue;
    const rawActs = Array.isArray(user.state.activities) ? user.state.activities : [];
    const cleanActs: ActivityRecord[] = [];
    for (const item of rawActs) {
      const clean = sanitizeActivityRecord(item);
      if (clean) cleanActs.push(clean);
      else healedCorruptRecords++;
    }
    if (cleanActs.length !== rawActs.length || !Array.isArray(user.state.activities)) {
      user.state.activities = cleanActs;
    }
    const dedupActs = dedupeRealActivitiesList(user.state.activities);
    if (dedupActs.removedCount > 0) {
      user.state.activities = dedupActs.items;
      healedCorruptRecords += dedupActs.removedCount;
      trackServerEvent('server_activities_deduped', {
        userId: user.id,
        path: 'boot_heal',
        props: { removedCount: dedupActs.removedCount, remaining: dedupActs.items.length },
      });
    }
    if (!Array.isArray(user.state.orders)) user.state.orders = [];
    if (!Array.isArray(user.state.writebackLogs)) user.state.writebackLogs = [];
    // Auto-heal legacy dirty IntervalsT / truncated / empty / PascalCase-dropped workout blocks in activePlan & scheduledWorkouts
    if (user.state.activePlan?.days && Array.isArray(user.state.activePlan.days)) {
      let planHealed = false;
      for (const day of user.state.activePlan.days) {
        if (day?.workout) {
          const h = healWorkoutObject(day.workout);
          if (h.healed) {
            day.workout = h.workout;
            day.workoutId = h.workout.id;
            if (day.stimulusTag !== 'milestone_retest' && day.stimulusTag !== 'race_day') {
              day.title = h.workout.name;
            }
            const estAvgW = Math.round(
              (user.state.profile?.ftp || 200) *
                Math.max(0.52, (h.workout.normalized_power_pct || 0.65) * 0.94)
            );
            day.nutrition = calculateDailyNutrition({
              date: day.date,
              weightKg: user.state.profile?.weightKg || 65,
              gender: user.state.profile?.gender || 'M',
              movingSec: h.workout.duration_seconds,
              avgWatts: estAvgW,
              isQuality: day.dayType === 'quality',
              workSourceLabel: `计划约 ${estAvgW}W × ${(h.workout.duration_seconds / 3600).toFixed(1)}h`,
            });
            planHealed = true;
            healedCorruptRecords++;
          }
        }
      }
      if (planHealed) {
        user.state.activePlan = enrichPlanWithCoachNotes(user.state.activePlan, {
          ftp: user.state.profile?.ftp || 200,
          coachMemory: user.state.coachMemory,
        });
      }
      // Re-validate dynamicAdjustmentAlert on boot so stale/cross-week alerts auto-clear
      const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const refreshedAlert = evaluateDynamicAdjustmentAlert({
        days: user.state.activePlan.days,
        recentActivities: user.state.activities || [],
        referenceDate: todayCn,
        allowBackToBack: Boolean(user.state.activePlan.input?.allowBackToBack),
        dismissedAlertKeys: user.state.activePlan.dismissedDynamicAlertKeys,
      });
      if (
        JSON.stringify(user.state.activePlan.dynamicAdjustmentAlert ?? null) !==
        JSON.stringify(refreshedAlert ?? null)
      ) {
        user.state.activePlan.dynamicAdjustmentAlert = refreshedAlert;
        healedCorruptRecords++;
      }
    }
    if (Array.isArray(user.state.scheduledWorkouts)) {
      const healedById = new Map<string, ScheduledWorkoutItem>();
      for (let i = 0; i < user.state.scheduledWorkouts.length; i++) {
        const item = user.state.scheduledWorkouts[i];
        if (item?.workout) {
          const h = healWorkoutObject(item.workout);
          if (h.healed) {
            item.workout = h.workout;
            healedCorruptRecords++;
          }
          const titleHeal = healScheduledWorkoutTitleBlockMismatch(item);
          if (titleHeal.healed) {
            user.state.scheduledWorkouts[i] = titleHeal.item;
            healedCorruptRecords++;
          }
        }
        const cur = user.state.scheduledWorkouts[i];
        if (cur?.id) healedById.set(cur.id, cur);
      }
      // Also sync any embedded chat calendar receipt entries so clicking inside TodayCoachCard opens the healed workout!
      const chatMsgs = user.state.coachChat?.messages;
      if (Array.isArray(chatMsgs)) {
        for (const msg of chatMsgs) {
          const addedList = msg?.scheduledCalendar?.addedItems;
          if (!Array.isArray(addedList)) continue;
          for (let j = 0; j < addedList.length; j++) {
            const entry = addedList[j];
            if (!entry) continue;
            const matchedSched = entry.itemId ? healedById.get(entry.itemId) : undefined;
            if (matchedSched && matchedSched.workout) {
              if (
                entry.workout?.id !== matchedSched.workout.id ||
                entry.title !== matchedSched.title
              ) {
                addedList[j] = {
                  ...entry,
                  title: matchedSched.title,
                  durationMin: Math.round((matchedSched.workout.duration_seconds || 3600) / 60),
                  category: matchedSched.workout.category,
                  npPct: Math.round((matchedSched.workout.normalized_power_pct || 0.65) * 100),
                  workout: matchedSched.workout,
                };
                healedCorruptRecords++;
              }
            } else if (entry.workout) {
              const fakeItem: ScheduledWorkoutItem = {
                id: entry.itemId || 'chat_entry',
                date: entry.date,
                source: 'today_coach',
                workoutId: entry.workout.id,
                workout: entry.workout,
                title: entry.title,
                status: 'planned',
                createdAt: '',
                updatedAt: '',
              };
              const th = healScheduledWorkoutTitleBlockMismatch(fakeItem);
              if (th.healed && th.item.workout) {
                addedList[j] = {
                  ...entry,
                  title: th.item.title,
                  durationMin: Math.round((th.item.workout.duration_seconds || 3600) / 60),
                  category: th.item.workout.category,
                  npPct: Math.round((th.item.workout.normalized_power_pct || 0.65) * 100),
                  workout: th.item.workout,
                };
                healedCorruptRecords++;
              }
            }
          }
        }
      }
      const dedup = dedupeScheduledWorkouts(user.state.scheduledWorkouts);
      if (dedup.removedCount > 0) {
        user.state.scheduledWorkouts = dedup.items;
        healedCorruptRecords += dedup.removedCount;
      }
      const rec = reconcileScheduledWorkoutsWithActivities(user.state);
      if (rec.changed) healedCorruptRecords += rec.reconciledCount + rec.revertedCount;
    }
    const healedMeals = healLegacyFallbackNutritionLogs(
      user.state.nutritionLogs,
      user.state.customFoods
    );
    if (healedMeals > 0) healedCorruptRecords += healedMeals;
    if (user.state.coachBrain || user.state.coachMemory?.customNotes) {
      const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const healedBrain = healCoachBrainAndMemory(
        user.state.coachBrain,
        user.state.coachMemory,
        todayCn
      );
      if (healedBrain.changed) {
        if (healedBrain.brain) user.state.coachBrain = healedBrain.brain;
        if (healedBrain.legacyMemory) user.state.coachMemory = healedBrain.legacyMemory;
        healedCorruptRecords += Math.max(1, healedBrain.removedEpisodes + healedBrain.cleanedNotesCount);
      }
    }
  }
  return healedCorruptRecords;
}

export function loadMultiUserDb(): MultiUserDb {
  const dir = path.resolve(getDataDir());
  if (cachedDb && cachedDbDir === dir) return cachedDb;
  fs.mkdirSync(dir, { recursive: true });

  const engine = getSqliteEngine(dir);
  if (engine.hasAnyPersistedData()) {
    const loaded = engine.loadAll(sanitizeActivityRecord);
    const healed = healLoadedMultiUserDb(loaded);
    cachedDb = loaded;
    cachedDbDir = dir;
    if (healed > 0) {
      console.warn(
        `[CyclingHub Store] Auto-healed ${healed} corrupted activity/workout record(s) in cycling-hub.sqlite`
      );
      engine.sync(cachedDb);
    }
    return cachedDb;
  }

  // One-time seamless migration from legacy users-db.json -> cycling-hub.sqlite (WAL mode)
  const legacyFile = getLegacyJsonDbFile();
  if (fs.existsSync(legacyFile)) {
    try {
      const backupFile = path.join(dir, 'users-db.pre-sqlite.bak.json');
      if (!fs.existsSync(backupFile)) {
        try {
          fs.copyFileSync(legacyFile, backupFile);
          fs.chmodSync(backupFile, 0o600);
        } catch {
          // best-effort backup copy; original users-db.json is also never deleted
        }
      }
      const parsed = JSON.parse(fs.readFileSync(legacyFile, 'utf-8'));
      if (parsed && parsed.version === 2 && parsed.users) {
        const loaded: MultiUserDb = { ...emptyDb(), ...parsed };
        const healed = healLoadedMultiUserDb(loaded);
        cachedDb = loaded;
        cachedDbDir = dir;
        engine.sync(cachedDb);
        const totalUsers = Object.keys(loaded.users).length;
        const totalActs = Object.values(loaded.users).reduce(
          (s, u) => s + (u?.state?.activities?.length || 0),
          0
        );
        console.log(
          `[CyclingHub Store] Migrated ${totalUsers} user(s) & ${totalActs} ride(s) from users-db.json -> cycling-hub.sqlite (WAL mode${
            healed > 0 ? `, auto-healed ${healed} record(s)` : ''
          })`
        );
        return cachedDb;
      }
    } catch {
      // fall through to clean db if legacy JSON is unreadable
    }
  }

  cachedDb = emptyDb();
  cachedDbDir = dir;
  engine.sync(cachedDb);
  return cachedDb;
}

export function saveMultiUserDb(db: MultiUserDb, hint?: SqliteSyncHint): void {
  const dir = path.resolve(getDataDir());
  cachedDb = db;
  cachedDbDir = dir;
  getSqliteEngine(dir).sync(db, hint);
}

// ── User Accounts & Sessions ──────────────────────────────

export function findUserByAccount(normalizedAccount: string): StoredUserAccount | null {
  const db = loadMultiUserDb();
  const uid = db.accountIndex[normalizedAccount];
  return uid ? db.users[uid] || null : null;
}

export function findUserById(userId: string): StoredUserAccount | null {
  const db = loadMultiUserDb();
  return db.users[userId] || null;
}

export function findUserIdByStravaAthleteId(stravaAthleteId: string): string | null {
  const db = loadMultiUserDb();
  for (const user of Object.values(db.users)) {
    if (user.state.connections.strava.athleteId === stravaAthleteId) {
      return user.id;
    }
  }
  return null;
}

export function countConnectedStravaAthletes(): number {
  const db = loadMultiUserDb();
  const ids = new Set<string>();
  let fallbackCount = 0;
  for (const user of Object.values(db.users)) {
    const conn = user.state?.connections?.strava;
    if (conn?.connected) {
      if (conn.athleteId) ids.add(String(conn.athleteId));
      else fallbackCount++;
    }
  }
  return ids.size + fallbackCount;
}

export function findUserByProviderAthleteId(
  provider: 'icu' | 'strava',
  athleteId: string
): StoredUserAccount | null {
  if (!athleteId || athleteId === '0') return null;
  const db = loadMultiUserDb();
  const byIndex = db.accountIndex[`${provider}:${athleteId}`];
  if (byIndex && db.users[byIndex]) return db.users[byIndex];
  for (const user of Object.values(db.users)) {
    if (user.state.connections[provider].athleteId === athleteId) {
      return user;
    }
  }
  return null;
}

export function findOrCreateOAuthUser(params: {
  provider: 'icu' | 'strava';
  athleteId: string;
  email?: string;
  nickname?: string;
  gender?: 'M' | 'F';
  weightKg?: number;
  ftp?: number;
}): { user: StoredUserAccount; isNewUser: boolean } {
  const db = loadMultiUserDb();
  const normalizedEmail =
    params.email && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(params.email.trim().toLowerCase())
      ? params.email.trim().toLowerCase()
      : undefined;

  // 1) Match by provider athleteId first
  let existing = findUserByProviderAthleteId(params.provider, params.athleteId);

  // 2) Otherwise merge by email if an account with the same email already exists
  if (!existing && normalizedEmail) {
    existing = findUserByAccount(normalizedEmail);
  }

  if (existing) {
    let dirty = false;
    const providerKey = `${params.provider}:${params.athleteId}`;
    if (params.athleteId && params.athleteId !== '0' && !db.accountIndex[providerKey]) {
      db.accountIndex[providerKey] = existing.id;
      dirty = true;
    }
    if (normalizedEmail && !existing.email) {
      existing.email = normalizedEmail;
      if (!db.accountIndex[normalizedEmail]) db.accountIndex[normalizedEmail] = existing.id;
      if (existing.account.startsWith('icu:') || existing.account.startsWith('strava:')) {
        existing.account = normalizedEmail;
        existing.accountKind = 'email';
      }
      dirty = true;
    }
    if (dirty) saveMultiUserDb(db);
    return { user: existing, isNewUser: false };
  }

  const primaryAccount = normalizedEmail || `${params.provider}:${params.athleteId}`;
  const user = createUserAccount({
    account: primaryAccount,
    accountKind: normalizedEmail ? 'email' : params.provider,
    email: normalizedEmail,
    nickname: params.nickname || (params.provider === 'icu' ? 'Intervals 骑友' : 'Strava 骑友'),
    gender: params.gender,
    weightKg: params.weightKg,
    ftp: params.ftp,
  });

  // Also index by provider:athleteId so future OAuth logins always find the same user
  if (params.athleteId && params.athleteId !== '0') {
    const fresh = loadMultiUserDb();
    fresh.accountIndex[`${params.provider}:${params.athleteId}`] = user.id;
    saveMultiUserDb(fresh);
  }

  return { user, isNewUser: true };
}

export function createUserAccount(params: {
  account: string;
  accountKind: 'phone' | 'email' | 'icu' | 'strava';
  email?: string;
  passwordHash?: string;
  nickname?: string;
  gender?: 'M' | 'F';
  weightKg?: number;
  ftp?: number;
}): StoredUserAccount {
  const db = loadMultiUserDb();
  if (db.accountIndex[params.account]) {
    throw new Error('该邮箱或账号已注册，请直接登录');
  }
  const id = `u_${crypto.randomBytes(8).toString('hex')}`;
  const defaultNick =
    params.nickname?.trim() ||
    (params.accountKind === 'phone'
      ? `骑友${params.account.slice(-4)}`
      : params.accountKind === 'email'
        ? params.account.split('@')[0]
        : '骑行者');

  const user: StoredUserAccount = {
    id,
    account: params.account,
    accountKind: params.accountKind,
    email: params.email || (params.accountKind === 'email' ? params.account : undefined),
    passwordHash: params.passwordHash,
    createdAt: new Date().toISOString(),
    state: defaultUserTenantState(id, {
      nickname: defaultNick,
      gender: params.gender,
      weightKg: params.weightKg,
      ftp: params.ftp,
    }),
  };

  db.users[id] = user;
  db.accountIndex[params.account] = id;
  if (user.email) db.accountIndex[user.email] = id;
  saveMultiUserDb(db);
  return user;
}

export function createSessionForUser(userId: string): string {
  const db = loadMultiUserDb();
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const now = Date.now();
  // Prune expired sessions opportunistically
  for (const [h, s] of Object.entries(db.sessions)) {
    if (s.expiresAt < now) delete db.sessions[h];
  }
  db.sessions[tokenHash] = {
    userId,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + SESSION_TTL_SECONDS * 1000,
  };
  saveMultiUserDb(db, { onlySessions: true });
  return rawToken;
}

export function resolveSessionUser(rawToken: string | null): StoredUserAccount | null {
  if (!rawToken) return null;
  const db = loadMultiUserDb();
  const tokenHash = hashSessionToken(rawToken);
  const sess = db.sessions[tokenHash];
  if (!sess) return null;
  if (sess.expiresAt < Date.now()) {
    delete db.sessions[tokenHash];
    saveMultiUserDb(db, { onlySessions: true });
    return null;
  }
  return db.users[sess.userId] || null;
}

export function deleteSessionByToken(rawToken: string | null): void {
  if (!rawToken) return;
  const db = loadMultiUserDb();
  const tokenHash = hashSessionToken(rawToken);
  if (db.sessions[tokenHash]) {
    delete db.sessions[tokenHash];
    saveMultiUserDb(db, { onlySessions: true });
  }
}

export function issueSmsOtp(phone: string): { code: string; ttlSec: number } {
  const db = loadMultiUserDb();
  const existing = db.smsCodes[phone];
  const now = Date.now();
  if (existing && now - existing.sentAt < 30_000) {
    const wait = Math.ceil((30_000 - (now - existing.sentAt)) / 1000);
    throw new Error(`发送过于频繁，请 ${wait} 秒后再试`);
  }
  const code = String(crypto.randomInt(100000, 999999));
  db.smsCodes[phone] = {
    code,
    sentAt: now,
    expiresAt: now + 5 * 60_000,
    attempts: 0,
  };
  saveMultiUserDb(db, { onlySms: true });
  return { code, ttlSec: 300 };
}

export function verifySmsOtp(phone: string, code: string): boolean {
  const db = loadMultiUserDb();
  const rec = db.smsCodes[phone];
  if (!rec) return false;
  if (Date.now() > rec.expiresAt) {
    delete db.smsCodes[phone];
    saveMultiUserDb(db, { onlySms: true });
    return false;
  }
  rec.attempts += 1;
  if (rec.attempts > 5) {
    delete db.smsCodes[phone];
    saveMultiUserDb(db, { onlySms: true });
    return false;
  }
  if (rec.code !== code.trim()) {
    saveMultiUserDb(db, { onlySms: true });
    return false;
  }
  delete db.smsCodes[phone];
  saveMultiUserDb(db, { onlySms: true });
  return true;
}

// ── Per-User Isolated Tenant Accessors ────────────────────

export function getUserState(userId: string): UserTenantState {
  const user = findUserById(userId);
  if (!user) throw new Error('用户不存在或登录已失效');
  // Backfill newly added fields & guard against corrupted activity entries seamlessly
  if (!user.state.nutritionGoal) user.state.nutritionGoal = 'maintain';
  if (!user.state.nutritionLogs) user.state.nutritionLogs = {};
  if (!Array.isArray(user.state.scheduledWorkouts)) user.state.scheduledWorkouts = [];
  if (!Array.isArray(user.state.activities)) {
    user.state.activities = [];
  } else {
    if (
      user.state.activities.some(
        (a) => !a || typeof a.id !== 'string' || typeof a.date !== 'string' || !Array.isArray(a.workBlocks)
      )
    ) {
      user.state.activities = user.state.activities
        .map((a) => sanitizeActivityRecord(a))
        .filter((a): a is ActivityRecord => a !== null);
    }
    // Fast O(N) duplicate stravaActivityId check on hot read path
    const seenStravaIds = new Set<string>();
    let hasDupStrava = false;
    for (const a of user.state.activities) {
      if (a?.stravaActivityId) {
        const sid = String(a.stravaActivityId);
        if (seenStravaIds.has(sid)) {
          hasDupStrava = true;
          break;
        }
        seenStravaIds.add(sid);
      }
    }
    if (hasDupStrava) {
      const deduped = dedupeRealActivitiesList(user.state.activities);
      if (deduped.removedCount > 0) {
        user.state.activities = deduped.items;
        const db = loadMultiUserDb();
        if (db.users[userId]) {
          db.users[userId].state = user.state;
          saveMultiUserDb(db, { onlyUserId: userId });
        }
        trackServerEvent('server_activities_deduped', {
          userId,
          path: 'state_read',
          props: { removedCount: deduped.removedCount, remaining: deduped.items.length },
        });
      }
    }
  }
  return user.state;
}

export function saveUserState(userId: string, state: UserTenantState): void {
  const db = loadMultiUserDb();
  if (!db.users[userId]) throw new Error('用户不存在');
  db.users[userId].state = state;
  saveMultiUserDb(db, { onlyUserId: userId });
}

export function getEmpiricalPool(): BenchmarkSample[] {
  return loadMultiUserDb().empiricalPool;
}

export function upsertEmpiricalSample(userId: string, sample: Omit<BenchmarkSample, 'userId'>): void {
  const db = loadMultiUserDb();
  // Anonymize userId inside cross-user empirical pool via SHA-256
  const anonId = crypto.createHash('sha256').update(`bench:${userId}`).digest('hex').slice(0, 16);
  const full: BenchmarkSample = { ...sample, userId: anonId };
  const idx = db.empiricalPool.findIndex((s) => s.userId === anonId);
  if (idx >= 0) db.empiricalPool[idx] = full;
  else db.empiricalPool.push(full);
  saveMultiUserDb(db, { onlyEmpiricalAnonId: anonId });
}

export function saveConnectionTokens(
  userId: string,
  provider: 'icu' | 'strava',
  tokens: {
    accessToken: string;
    refreshToken?: string;
    expiresAt?: number;
    athleteId?: string;
    athleteName?: string;
    scopes?: string;
    authType?: 'oauth' | 'api_key';
  }
) {
  const db = loadMultiUserDb();
  const state = getUserState(userId);
  const resolvedAthleteId = tokens.athleteId || state.connections[provider]?.athleteId;
  state.connections[provider] = {
    provider,
    connected: true,
    authType: tokens.authType || state.connections[provider]?.authType || 'oauth',
    athleteId: resolvedAthleteId,
    athleteName: tokens.athleteName || state.connections[provider]?.athleteName,
    scopes: tokens.scopes || state.connections[provider]?.scopes,
    encryptedAccessToken: encryptSecret(tokens.accessToken),
    encryptedRefreshToken: tokens.refreshToken
      ? encryptSecret(tokens.refreshToken)
      : state.connections[provider]?.encryptedRefreshToken,
    expiresAt: tokens.expiresAt ?? state.connections[provider]?.expiresAt,
    connectedAt: state.connections[provider]?.connectedAt || new Date().toISOString(),
    lastSyncAt: state.connections[provider]?.lastSyncAt,
    skippedStravaStubs: state.connections[provider]?.skippedStravaStubs,
    lastFetchedCount: state.connections[provider]?.lastFetchedCount,
  };
  if (resolvedAthleteId && resolvedAthleteId !== '0') {
    db.accountIndex[`${provider}:${resolvedAthleteId}`] = userId;
  }
  saveUserState(userId, state);
}

const MEMBERSHIP_TIER_RANK: Record<AthleteProfile['membership'], number> = {
  free: 0,
  pro_race: 1,
  pro: 2,
};

/**
 * Losslessly merges two split user accounts (e.g. when a rider initially signed in via Strava
 * and redeemed Pro, later signed in via Intervals.icu creating a second account, and then
 * linked Strava or ICU). Preserves highest Pro tier & latest expiry, tokens, orders, rides,
 * plans, nutrition logs, and re-points all active sessions so neither connection nor Pro is ever lost.
 */
export function mergeUserAccounts(userIdA: string, userIdB: string): StoredUserAccount {
  const db = loadMultiUserDb();
  const uA = db.users[userIdA];
  const uB = db.users[userIdB];
  if (!uA && !uB) throw new Error('待合并账号不存在');
  if (!uB || userIdA === userIdB) return uA!;
  if (!uA) return uB;

  // Prefer keeping the account with higher Pro tier (or earlier creation time on tie) as survivor
  const rankA = MEMBERSHIP_TIER_RANK[uA.state.profile.membership] ?? 0;
  const rankB = MEMBERSHIP_TIER_RANK[uB.state.profile.membership] ?? 0;
  const aIsSurvivor =
    rankA > rankB ||
    (rankA === rankB && (Date.parse(uA.createdAt) || 0) <= (Date.parse(uB.createdAt) || 0));
  const survivor = aIsSurvivor ? uA : uB;
  const absorbed = aIsSurvivor ? uB : uA;

  // 1) Membership, Pro expiry, Orders & Redeemed Codes
  const survRank = MEMBERSHIP_TIER_RANK[survivor.state.profile.membership] ?? 0;
  const absRank = MEMBERSHIP_TIER_RANK[absorbed.state.profile.membership] ?? 0;
  if (absRank > survRank) {
    survivor.state.profile.membership = absorbed.state.profile.membership;
  }
  const expA = survivor.state.profile.proExpiresAt ? Date.parse(survivor.state.profile.proExpiresAt) : 0;
  const expB = absorbed.state.profile.proExpiresAt ? Date.parse(absorbed.state.profile.proExpiresAt) : 0;
  if (expB > expA && Number.isFinite(expB)) {
    survivor.state.profile.proExpiresAt = absorbed.state.profile.proExpiresAt;
  }

  const seenOrders = new Set((survivor.state.orders || []).map((o) => o.orderNo));
  for (const ord of absorbed.state.orders || []) {
    if (ord?.orderNo && !seenOrders.has(ord.orderNo)) {
      survivor.state.orders.push(ord);
      seenOrders.add(ord.orderNo);
    }
  }
  survivor.state.usedRedeemCodes = Array.from(
    new Set([...(survivor.state.usedRedeemCodes || []), ...(absorbed.state.usedRedeemCodes || [])])
  );

  // 2) Email, Password & Profile fields
  if (!survivor.email && absorbed.email) {
    survivor.email = absorbed.email;
    if (survivor.account.startsWith('icu:') || survivor.account.startsWith('strava:')) {
      survivor.account = absorbed.email;
      survivor.accountKind = 'email';
    }
  }
  if (!survivor.passwordHash && absorbed.passwordHash) {
    survivor.passwordHash = absorbed.passwordHash;
  }
  if (
    (survivor.state.profile.nickname === '骑行者' || survivor.state.profile.nickname.startsWith('骑友')) &&
    absorbed.state.profile.nickname &&
    absorbed.state.profile.nickname !== '骑行者'
  ) {
    survivor.state.profile.nickname = absorbed.state.profile.nickname;
  }

  // 3) Provider Connections (preserve connected tokens from either side)
  for (const p of ['icu', 'strava'] as const) {
    const sConn = survivor.state.connections[p];
    const aConn = absorbed.state.connections[p];
    if ((!sConn?.connected || !sConn.encryptedAccessToken) && aConn?.connected && aConn.encryptedAccessToken) {
      survivor.state.connections[p] = { ...aConn };
    }
  }

  // 4) Plans, Scheduled Workouts, Custom Foods, Nutrition Logs & Writeback Logs
  if (!survivor.state.activePlan && absorbed.state.activePlan) {
    survivor.state.activePlan = absorbed.state.activePlan;
  }
  const seenSched = new Set((survivor.state.scheduledWorkouts || []).map((w) => w.id));
  if (!Array.isArray(survivor.state.scheduledWorkouts)) survivor.state.scheduledWorkouts = [];
  for (const item of absorbed.state.scheduledWorkouts || []) {
    if (item?.id && !seenSched.has(item.id)) {
      survivor.state.scheduledWorkouts.push(item);
      seenSched.add(item.id);
    }
  }
  const mergedSchedDedup = dedupeScheduledWorkouts(survivor.state.scheduledWorkouts);
  if (mergedSchedDedup.removedCount > 0) {
    survivor.state.scheduledWorkouts = mergedSchedDedup.items;
  }
  if (!Array.isArray(survivor.state.customFoods)) survivor.state.customFoods = [];
  const seenFoodNames = new Set(survivor.state.customFoods.map((f) => f.name.trim().toLowerCase()));
  for (const f of absorbed.state.customFoods || []) {
    if (f?.name && !seenFoodNames.has(f.name.trim().toLowerCase())) {
      survivor.state.customFoods.push(f);
      seenFoodNames.add(f.name.trim().toLowerCase());
    }
  }
  if (Array.isArray(absorbed.state.customFuelPantry) && absorbed.state.customFuelPantry.length > 0) {
    if (!Array.isArray(survivor.state.customFuelPantry)) {
      survivor.state.customFuelPantry = [...absorbed.state.customFuelPantry];
    } else {
      const seenFuelIds = new Set(survivor.state.customFuelPantry.map((f) => f.id));
      for (const f of absorbed.state.customFuelPantry) {
        if (f?.id && !seenFuelIds.has(f.id)) {
          survivor.state.customFuelPantry.push(f);
          seenFuelIds.add(f.id);
        }
      }
    }
  }
  if (Array.isArray(absorbed.state.customDailySupplements) && absorbed.state.customDailySupplements.length > 0) {
    if (!Array.isArray(survivor.state.customDailySupplements)) {
      survivor.state.customDailySupplements = [...absorbed.state.customDailySupplements];
    } else {
      const seenSuppIds = new Set(survivor.state.customDailySupplements.map((s) => s.id));
      for (const s of absorbed.state.customDailySupplements) {
        if (s?.id && !seenSuppIds.has(s.id)) {
          survivor.state.customDailySupplements.push(s);
          seenSuppIds.add(s.id);
        }
      }
    }
  }
  if (!survivor.state.nutritionLogs) survivor.state.nutritionLogs = {};
  for (const [dateKey, entries] of Object.entries(absorbed.state.nutritionLogs || {})) {
    const cur = survivor.state.nutritionLogs[dateKey] || [];
    const seenMeals = new Set(cur.map((m) => m.id));
    for (const m of entries || []) {
      if (m?.id && !seenMeals.has(m.id)) {
        cur.push(m);
        seenMeals.add(m.id);
      }
    }
    if (cur.length > 0) survivor.state.nutritionLogs[dateKey] = cur;
  }
  const seenWb = new Set((survivor.state.writebackLogs || []).map((w) => w.id));
  for (const w of absorbed.state.writebackLogs || []) {
    if (w?.id && !seenWb.has(w.id)) {
      survivor.state.writebackLogs.push(w);
      seenWb.add(w.id);
    }
  }
  survivor.state.writebackLogs = (survivor.state.writebackLogs || [])
    .sort((x, y) => String(y.timestamp || '').localeCompare(String(x.timestamp || '')))
    .slice(0, 30);

  // 5) Re-point all accountIndex keys & active browser sessions from absorbed -> survivor
  for (const [k, uid] of Object.entries(db.accountIndex)) {
    if (uid === absorbed.id) db.accountIndex[k] = survivor.id;
  }
  if (survivor.email) db.accountIndex[survivor.email] = survivor.id;
  for (const p of ['icu', 'strava'] as const) {
    const athId = survivor.state.connections[p]?.athleteId;
    if (athId && athId !== '0') db.accountIndex[`${p}:${athId}`] = survivor.id;
  }
  for (const sess of Object.values(db.sessions)) {
    if (sess.userId === absorbed.id) sess.userId = survivor.id;
  }

  const absorbedActivities = Array.isArray(absorbed.state.activities) ? absorbed.state.activities : [];
  delete db.users[absorbed.id];
  saveMultiUserDb(db);

  if (absorbedActivities.length > 0) {
    upsertRealActivities(survivor.id, absorbedActivities);
  }
  return db.users[survivor.id];
}

/**
 * When an already-authenticated user binds Strava or Intervals.icu, checks if that
 * provider athleteId (or email) was previously registered on a split account and merges them
 * automatically so the user never loses Pro membership or connected platforms.
 */
export function resolveAndMergeProviderAccount(params: {
  existingUserId: string;
  provider: 'icu' | 'strava';
  athleteId?: string;
  email?: string;
}): string {
  let currentId = params.existingUserId;
  if (params.athleteId && params.athleteId !== '0') {
    const byProvider = findUserByProviderAthleteId(params.provider, params.athleteId);
    if (byProvider && byProvider.id !== currentId) {
      currentId = mergeUserAccounts(currentId, byProvider.id).id;
    }
  }
  const cleanEmail =
    params.email && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(params.email.trim().toLowerCase())
      ? params.email.trim().toLowerCase()
      : undefined;
  if (cleanEmail) {
    const byEmail = findUserByAccount(cleanEmail);
    if (byEmail && byEmail.id !== currentId) {
      currentId = mergeUserAccounts(currentId, byEmail.id).id;
    }
  }
  return currentId;
}

export function readConnectionTokens(
  userId: string,
  provider: 'icu' | 'strava'
): {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  athleteId?: string;
  authType: 'oauth' | 'api_key';
} | null {
  const state = getUserState(userId);
  const conn = state.connections[provider];
  if (!conn?.connected || !conn.encryptedAccessToken) return null;
  return {
    accessToken: decryptSecret(conn.encryptedAccessToken),
    refreshToken: conn.encryptedRefreshToken ? decryptSecret(conn.encryptedRefreshToken) : '',
    expiresAt: conn.expiresAt || 0,
    athleteId: conn.athleteId,
    authType: conn.authType || 'oauth',
  };
}

const WRITEBACK_RANK: Record<string, number> = {
  written: 4,
  preview: 3,
  skipped: 2,
  failed: 1,
  idle: 0,
};

function countPositiveCpWindows(act: ActivityRecord): number {
  return Object.values(act.cpWindows || {}).filter((v) => v && v.watts > 0).length;
}

function hasWattsOrHrConflict(a: ActivityRecord, b: ActivityRecord): boolean {
  if (a.avgWatts >= 30 && b.avgWatts >= 30) {
    const wDiff = Math.abs(a.avgWatts - b.avgWatts) / Math.max(a.avgWatts, b.avgWatts);
    if (wDiff > 0.22) return true;
  }
  if (a.avgHr && b.avgHr && a.avgHr >= 60 && b.avgHr >= 60) {
    if (Math.abs(a.avgHr - b.avgHr) > 10) return true;
  }
  return false;
}

function comparePreferredPrimary(a: ActivityRecord, b: ActivityRecord): number {
  // Prefer non-Strava source for benchmark eligibility
  if (a.isStravaDerived !== b.isStravaDerived) {
    return a.isStravaDerived ? 1 : -1;
  }
  // Prefer richer stream / CP data
  const cpDiff = countPositiveCpWindows(b) - countPositiveCpWindows(a);
  if (cpDiff !== 0) return cpDiff;
  const spDiff = (b.streamPreview?.length ? 1 : 0) - (a.streamPreview?.length ? 1 : 0);
  if (spDiff !== 0) return spDiff;
  const wbDiff = (b.workBlocks?.length || 0) - (a.workBlocks?.length || 0);
  if (wbDiff !== 0) return wbDiff;
  // Prefer icu_* over fit_upload/strava
  const aIsIcu = a.id.startsWith('icu_') ? 1 : 0;
  const bIsIcu = b.id.startsWith('icu_') ? 1 : 0;
  if (aIsIcu !== bIsIcu) return bIsIcu - aIsIcu;
  return (b.movingSec || 0) - (a.movingSec || 0);
}

/**
 * Determines whether two activity records represent the same real-world ride across sources
 * or dual-recorded bike computers (Garmin + Wahoo).
 */
export function isDuplicateActivityPair(e: ActivityRecord, act: ActivityRecord): boolean {
  // 1) Exact .FIT file SHA-256 fingerprint match
  if (e.fitSha256 && act.fitSha256 && e.fitSha256 === act.fitSha256) return true;
  // 2) Exact activity id match
  if (e.id === act.id) return true;
  // 3) Highest-priority cross-source match: identical stravaActivityId (ignores auto-pause movingSec drift)
  if (
    e.stravaActivityId &&
    act.stravaActivityId &&
    String(e.stravaActivityId) === String(act.stravaActivityId)
  ) {
    return true;
  }

  const durDiffMax =
    Math.abs(e.movingSec - act.movingSec) / Math.max(60, Math.max(e.movingSec, act.movingSec));
  const durDiffMin =
    Math.abs(e.movingSec - act.movingSec) / Math.max(60, Math.min(e.movingSec, act.movingSec));
  const sameOrigin = e.originProvider === act.originProvider;

  // 4) Both carry UTC startEpochSec -> strict 15-minute window separates morning/evening & warmup/race rides
  if (e.startEpochSec && act.startEpochSec) {
    const deltaSec = Math.abs(e.startEpochSec - act.startEpochSec);
    if (deltaSec > 900) return false;
    if (deltaSec <= 90 && durDiffMax <= 0.15 && !hasWattsOrHrConflict(e, act)) return true;
    if (e.distanceKm > 5 && act.distanceKm > 5) {
      const distDiff =
        Math.abs(e.distanceKm - act.distanceKm) / Math.max(5, Math.min(e.distanceKm, act.distanceKm));
      if (distDiff <= 0.03 && durDiffMax <= 0.28 && !hasWattsOrHrConflict(e, act)) return true;
    }
    return false;
  }

  // 5) Same-day fuzzy match when at least one side lacks startEpochSec
  if (e.date !== act.date) return false;
  if (e.distanceKm > 5 && act.distanceKm > 5) {
    const distDiff =
      Math.abs(e.distanceKm - act.distanceKm) / Math.max(5, Math.min(e.distanceKm, act.distanceKm));
    if (!sameOrigin) {
      return distDiff <= 0.03 && durDiffMax <= 0.28 && !hasWattsOrHrConflict(e, act);
    }
    // Same-origin (e.g. two Zwift sessions on same day): strict guard to avoid collapsing warmup + race
    if (
      e.stravaActivityId &&
      act.stravaActivityId &&
      String(e.stravaActivityId) !== String(act.stravaActivityId)
    ) {
      return false;
    }
    return distDiff <= 0.015 && durDiffMax <= 0.08 && !hasWattsOrHrConflict(e, act);
  }

  if (e.distanceKm > 1 && act.distanceKm > 1) {
    const distDiff =
      Math.abs(e.distanceKm - act.distanceKm) / Math.max(1, Math.min(e.distanceKm, act.distanceKm));
    return !sameOrigin && distDiff <= 0.06 && durDiffMin <= 0.08 && !hasWattsOrHrConflict(e, act);
  }

  // Indoor/virtual rides without distance: cross-origin only + watts ±10%
  if (!sameOrigin && durDiffMax <= 0.08 && e.avgWatts > 20 && act.avgWatts > 20) {
    const wDiff = Math.abs(e.avgWatts - act.avgWatts) / Math.max(20, Math.min(e.avgWatts, act.avgWatts));
    return wDiff <= 0.1;
  }
  return false;
}

/**
 * Losslessly merges two duplicate records while preserving non-Strava benchmark eligibility,
 * richest 1Hz streams/CP curves, user check-in notes, AI review, and writeback status.
 */
export function mergeDuplicateActivityPair(a: ActivityRecord, b: ActivityRecord): ActivityRecord {
  const [primary, secondary] = comparePreferredPrimary(a, b) <= 0 ? [a, b] : [b, a];
  const pCp = countPositiveCpWindows(primary);
  const sCp = countPositiveCpWindows(secondary);
  const pWbRank = WRITEBACK_RANK[primary.writebackStatus || 'idle'] ?? 0;
  const sWbRank = WRITEBACK_RANK[secondary.writebackStatus || 'idle'] ?? 0;
  const pickWb = sWbRank > pWbRank ? secondary : primary;

  return {
    ...secondary,
    ...primary,
    id: primary.id,
    originProvider: primary.originProvider,
    isStravaDerived: primary.isStravaDerived,
    fitSha256: primary.fitSha256 || secondary.fitSha256,
    stravaActivityId: primary.stravaActivityId || secondary.stravaActivityId,
    startEpochSec: primary.startEpochSec || secondary.startEpochSec,
    distanceKm: primary.distanceKm > 0 ? primary.distanceKm : secondary.distanceKm,
    elevationM: primary.elevationM > 0 ? primary.elevationM : secondary.elevationM,
    avgWatts: primary.avgWatts > 0 ? primary.avgWatts : secondary.avgWatts,
    npWatts: primary.npWatts > 0 ? primary.npWatts : secondary.npWatts,
    workKj: primary.workKj > 0 ? primary.workKj : secondary.workKj,
    avgHr: primary.avgHr ?? secondary.avgHr ?? null,
    maxHr: primary.maxHr ?? secondary.maxHr ?? null,
    avgCadence: primary.avgCadence ?? secondary.avgCadence ?? null,
    avgLrBalance: primary.avgLrBalance ?? secondary.avgLrBalance ?? null,
    decouplingPct: primary.decouplingPct ?? secondary.decouplingPct ?? null,
    cpWindows: sCp > pCp ? secondary.cpWindows : primary.cpWindows,
    workBlocks:
      (primary.workBlocks?.length || 0) >= (secondary.workBlocks?.length || 0)
        ? primary.workBlocks
        : secondary.workBlocks,
    streamPreview: primary.streamPreview?.length ? primary.streamPreview : secondary.streamPreview,
    zoneSeconds: primary.zoneSeconds || secondary.zoneSeconds,
    countsAsQuality: Boolean(primary.countsAsQuality || secondary.countsAsQuality),
    aiReview: primary.aiReview || secondary.aiReview,
    aiReviewAt: primary.aiReview ? primary.aiReviewAt : secondary.aiReviewAt || primary.aiReviewAt,
    aiReviewVersion: primary.aiReview
      ? primary.aiReviewVersion
      : secondary.aiReviewVersion ?? primary.aiReviewVersion,
    aiReviewModel: primary.aiReview
      ? primary.aiReviewModel
      : secondary.aiReviewModel || primary.aiReviewModel,
    subjectiveFeel: primary.subjectiveFeel ?? secondary.subjectiveFeel,
    feel: primary.feel ?? secondary.feel,
    rpe: primary.rpe ?? secondary.rpe,
    checkinAt: primary.checkinAt || secondary.checkinAt,
    writebackStatus: pickWb.writebackStatus || 'idle',
    writebackHash: pickWb.writebackHash || primary.writebackHash || secondary.writebackHash,
  };
}

/**
 * Pure, idempotent deduplication pass over an activity array.
 * Always keeps non-Strava records as primary and merges check-ins, AI reviews, and 1Hz streams losslessly.
 */
export function dedupeRealActivitiesList(activities: ActivityRecord[]): {
  items: ActivityRecord[];
  removedCount: number;
  removedIds: string[];
} {
  const valid = activities
    .map((a) => sanitizeActivityRecord(a))
    .filter((a): a is ActivityRecord => a !== null);
  const originalIds = new Set(valid.map((a) => a.id));

  // Process non-Strava entries before Strava entries so primary IDs stay deterministic
  const ordered = [...valid].sort((a, b) => {
    const p = comparePreferredPrimary(a, b);
    if (p !== 0) return p;
    return (b.date || '').localeCompare(a.date || '');
  });

  const survivors: ActivityRecord[] = [];
  for (const act of ordered) {
    const dupIdx = survivors.findIndex((e) => isDuplicateActivityPair(e, act));
    if (dupIdx >= 0) {
      survivors[dupIdx] = mergeDuplicateActivityPair(survivors[dupIdx], act);
    } else {
      survivors.push(act);
    }
  }

  survivors.sort((a, b) => {
    const dCmp = (b.date || '').localeCompare(a.date || '');
    if (dCmp !== 0) return dCmp;
    return (b.startEpochSec || 0) - (a.startEpochSec || 0);
  });

  const survivingIds = new Set(survivors.map((a) => a.id));
  const removedIds = Array.from(originalIds).filter((id) => !survivingIds.has(id));
  return {
    items: survivors,
    removedCount: Math.max(0, valid.length - survivors.length),
    removedIds,
  };
}

/**
 * Merge newly synced real activities into this user's isolated store:
 * - Priority 1: Exact `fitSha256` match -> idempotent skip (bulk .FIT / .ZIP safe).
 * - Priority 2: Exact `id` match -> update if richer streams arrived.
 * - Priority 3: Exact `stravaActivityId` match -> merge regardless of auto-pause movingSec drift.
 * - Priority 4: `startEpochSec` within 15m (or 90s) -> cross-source merge.
 * - Priority 5: Same-day fuzzy cross-source / dual-headunit merge (distance >5km ±3%, movingSec ±28%).
 * Always prioritizes non-Strava source (icu or fit_upload) for benchmark eligibility while
 * keeping stravaActivityId attached for Riduck auto-summary.
 */
export function upsertRealActivities(
  userId: string,
  incoming: ActivityRecord[]
): { added: number; updated: number; skippedDuplicates: number; totalReal: number } {
  const state = getUserState(userId);
  const existingInit = dedupeRealActivitiesList(state.activities);
  const existingReal = existingInit.items;
  const validIncoming = incoming
    .map((a) => sanitizeActivityRecord(a))
    .filter((a): a is ActivityRecord => a !== null);
  let added = 0;
  let updated = 0;
  let skippedDuplicates = 0;

  for (const act of validIncoming) {
    // 1) Exact .FIT file SHA-256 fingerprint match -> instant idempotent duplicate skip
    if (act.fitSha256) {
      const shaIdx = existingReal.findIndex((e) => e.fitSha256 && e.fitSha256 === act.fitSha256);
      if (shaIdx >= 0) {
        skippedDuplicates++;
        continue;
      }
    }

    const byId = existingReal.findIndex((e) => e.id === act.id);
    if (byId >= 0) {
      const prev = existingReal[byId];
      const prevCpCount = countPositiveCpWindows(prev);
      const incomingCpCount = countPositiveCpWindows(act);
      const incomingHasRicherStreams =
        incomingCpCount > prevCpCount ||
        (Boolean(act.streamPreview?.length) && !prev.streamPreview?.length) ||
        (act.workBlocks.length > 0 && prev.workBlocks.length === 0) ||
        (Boolean(act.zoneSeconds) && !prev.zoneSeconds);
      // Only skip identical re-upload of a local .FIT file; NEVER discard Phase-2 ICU/Strava stream enrichment!
      if (
        act.originProvider === 'fit_upload' &&
        prev.originProvider === 'fit_upload' &&
        !act.id.startsWith('icu_') &&
        !act.id.startsWith('strava_') &&
        !incomingHasRicherStreams
      ) {
        skippedDuplicates++;
        continue;
      }
      existingReal[byId] = {
        ...prev,
        ...act,
        fitSha256: prev.fitSha256 || act.fitSha256,
        stravaActivityId: prev.stravaActivityId || act.stravaActivityId,
        startEpochSec: act.startEpochSec || prev.startEpochSec,
        cpWindows: incomingCpCount >= prevCpCount ? act.cpWindows : prev.cpWindows,
        workBlocks: act.workBlocks.length > 0 ? act.workBlocks : prev.workBlocks,
        streamPreview: act.streamPreview?.length ? act.streamPreview : prev.streamPreview,
        zoneSeconds: act.zoneSeconds || prev.zoneSeconds,
        aiReview: act.aiReview || prev.aiReview,
        aiReviewAt: act.aiReview ? act.aiReviewAt : prev.aiReviewAt || act.aiReviewAt,
        aiReviewVersion: act.aiReview
          ? act.aiReviewVersion
          : prev.aiReviewVersion ?? act.aiReviewVersion,
        aiReviewModel: act.aiReview
          ? act.aiReviewModel
          : prev.aiReviewModel || act.aiReviewModel,
        subjectiveFeel: act.subjectiveFeel ?? prev.subjectiveFeel,
        feel: act.feel ?? prev.feel,
        rpe: act.rpe ?? prev.rpe,
        checkinAt: act.checkinAt || prev.checkinAt,
        writebackStatus: prev.writebackStatus || act.writebackStatus,
        writebackHash: prev.writebackHash || act.writebackHash,
      };
      updated++;
      continue;
    }

    const dupIdx = existingReal.findIndex((e) => isDuplicateActivityPair(e, act));

    if (dupIdx >= 0) {
      const prev = existingReal[dupIdx];
      const merged = mergeDuplicateActivityPair(prev, act);
      const changed =
        merged.id !== prev.id ||
        countPositiveCpWindows(merged) > countPositiveCpWindows(prev) ||
        Boolean(merged.streamPreview?.length && !prev.streamPreview?.length) ||
        Boolean(merged.stravaActivityId && !prev.stravaActivityId) ||
        Boolean(merged.startEpochSec && !prev.startEpochSec) ||
        (merged.workBlocks?.length || 0) > (prev.workBlocks?.length || 0) ||
        Boolean(merged.zoneSeconds && !prev.zoneSeconds);
      existingReal[dupIdx] = merged;
      if (changed) updated++;
      else skippedDuplicates++;
    } else {
      existingReal.push(act);
      added++;
    }
  }

  const finalDedup = dedupeRealActivitiesList(existingReal);
  const totalRemoved = existingInit.removedCount + finalDedup.removedCount;
  if (totalRemoved > 0) {
    trackServerEvent('server_activities_deduped', {
      userId,
      path: 'upsert_sync',
      props: { removedCount: totalRemoved, remaining: finalDedup.items.length },
    });
  }
  state.activities = finalDedup.items;
  saveUserState(userId, state);
  return { added, updated, skippedDuplicates, totalReal: finalDedup.items.length };
}

export function upsertScheduledWorkout(
  userId: string,
  item: Omit<ScheduledWorkoutItem, 'id' | 'createdAt' | 'updatedAt'>
): { item: ScheduledWorkoutItem; deduplicated: boolean } {
  const state = getUserState(userId);
  const nowIso = new Date().toISOString();
  const existingDedup = dedupeScheduledWorkouts(state.scheduledWorkouts || []);
  state.scheduledWorkouts = existingDedup.items;

  const matchIdx =
    item.status === 'skipped'
      ? -1
      : findMatchingScheduledWorkoutIndex(state.scheduledWorkouts, {
          ...item,
          status: item.status || 'planned',
        });

  if (matchIdx >= 0) {
    const merged = mergeScheduledWorkoutPair(state.scheduledWorkouts[matchIdx], item, nowIso);
    state.scheduledWorkouts[matchIdx] = merged;
    state.scheduledWorkouts.sort((a, b) => a.date.localeCompare(b.date));
    saveUserState(userId, state);
    return { item: merged, deduplicated: true };
  }

  const created: ScheduledWorkoutItem = {
    ...item,
    id: `sched_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    status: item.status || 'planned',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.scheduledWorkouts.push(created);
  state.scheduledWorkouts.sort((a, b) => a.date.localeCompare(b.date));
  saveUserState(userId, state);
  return { item: created, deduplicated: existingDedup.removedCount > 0 };
}

export function addScheduledWorkout(
  userId: string,
  item: Omit<ScheduledWorkoutItem, 'id' | 'createdAt' | 'updatedAt'>
): ScheduledWorkoutItem {
  return upsertScheduledWorkout(userId, item).item;
}

export function dedupeUserScheduledWorkouts(userId: string): { removedCount: number } {
  const state = getUserState(userId);
  const res = dedupeScheduledWorkouts(state.scheduledWorkouts || []);
  if (res.removedCount > 0) {
    state.scheduledWorkouts = res.items;
    saveUserState(userId, state);
  }
  return { removedCount: res.removedCount };
}

export function updateScheduledWorkout(
  userId: string,
  itemId: string,
  patch: Partial<
    Pick<
      ScheduledWorkoutItem,
      'date' | 'title' | 'notes' | 'status' | 'completedActivityId' | 'icuSyncedWorkoutId' | 'lastSyncedAt' | 'lastExportedFormat'
    >
  >
): ScheduledWorkoutItem | null {
  const state = getUserState(userId);
  const idx = state.scheduledWorkouts.findIndex((x) => x.id === itemId);
  if (idx < 0) return null;
  const updated: ScheduledWorkoutItem = {
    ...state.scheduledWorkouts[idx],
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  state.scheduledWorkouts[idx] = updated;
  state.scheduledWorkouts.sort((a, b) => a.date.localeCompare(b.date));
  saveUserState(userId, state);
  return updated;
}

export function deleteScheduledWorkout(userId: string, itemId: string): boolean {
  const state = getUserState(userId);
  const prevLen = state.scheduledWorkouts.length;
  state.scheduledWorkouts = state.scheduledWorkouts.filter((x) => x.id !== itemId);
  if (state.scheduledWorkouts.length === prevLen) return false;
  saveUserState(userId, state);
  return true;
}

export function upsertImportedIcuScheduledWorkouts(
  userId: string,
  events: Array<{
    icuEventId: string;
    date: string;
    title: string;
    notes?: string;
    workout: Workout;
  }>,
  window: { from: string; to: string }
): {
  added: number;
  updated: number;
  linked: number;
  removed: number;
  skippedExisting: number;
  totalInWindow: number;
} {
  const state = getUserState(userId);
  const nowIso = new Date().toISOString();
  const normTitle = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const appliedPlanDays =
    state.activePlan && state.activePlan.appliedToCalendar === true ? state.activePlan.days || [] : [];

  const seenEventIds = new Set<string>();
  let added = 0;
  let updated = 0;
  let linked = 0;
  let skippedExisting = 0;

  for (const ev of events) {
    seenEventIds.add(ev.icuEventId);

    // 1) Exact match by icuSyncedWorkoutId on existing scheduledWorkouts
    const existingByIdIdx = state.scheduledWorkouts.findIndex(
      (item) => item.icuSyncedWorkoutId && String(item.icuSyncedWorkoutId) === ev.icuEventId
    );
    if (existingByIdIdx >= 0) {
      const prev = state.scheduledWorkouts[existingByIdIdx];
      state.scheduledWorkouts[existingByIdIdx] = {
        ...prev,
        date: ev.date,
        title: ev.title,
        notes: ev.notes ?? prev.notes,
        workout: ev.workout,
        workoutId: ev.workout.id,
        lastSyncedAt: nowIso,
        updatedAt: nowIso,
      };
      updated++;
      continue;
    }

    // 2) Skip duplicating an applied AI Race Plan day that was previously pushed to ICU
    const matchesAppliedPlan = appliedPlanDays.some(
      (d) =>
        (d.icuSyncedWorkoutId && String(d.icuSyncedWorkoutId) === ev.icuEventId) ||
        (d.date === ev.date && d.workout && normTitle(d.workout.name) === normTitle(ev.title))
    );
    if (matchesAppliedPlan) {
      skippedExisting++;
      continue;
    }

    // 3) Same-date + same-title manually scheduled workout not yet linked to ICU event ID
    const sameDayManualIdx = state.scheduledWorkouts.findIndex(
      (item) =>
        !item.icuSyncedWorkoutId &&
        item.date === ev.date &&
        normTitle(item.title || item.workout?.name || '') === normTitle(ev.title)
    );
    if (sameDayManualIdx >= 0) {
      state.scheduledWorkouts[sameDayManualIdx] = {
        ...state.scheduledWorkouts[sameDayManualIdx],
        icuSyncedWorkoutId: ev.icuEventId,
        lastSyncedAt: nowIso,
        updatedAt: nowIso,
      };
      linked++;
      continue;
    }

    // 4) Insert fresh ICU-imported scheduled workout
    state.scheduledWorkouts.push({
      id: `sched_icu_${ev.icuEventId}`,
      date: ev.date,
      source: 'icu_import',
      workoutId: ev.workout.id,
      workout: ev.workout,
      title: ev.title,
      notes: ev.notes,
      status: 'planned',
      icuSyncedWorkoutId: ev.icuEventId,
      lastSyncedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    added++;
  }

  // 5) Prune stale `icu_import` items inside the queried [from, to] window that were deleted on Intervals.icu
  let removed = 0;
  state.scheduledWorkouts = state.scheduledWorkouts.filter((item) => {
    if (
      item.source === 'icu_import' &&
      item.date >= window.from &&
      item.date <= window.to &&
      item.icuSyncedWorkoutId &&
      !seenEventIds.has(String(item.icuSyncedWorkoutId))
    ) {
      removed++;
      return false;
    }
    return true;
  });

  state.scheduledWorkouts.sort((a, b) => a.date.localeCompare(b.date));
  saveUserState(userId, state);

  return {
    added,
    updated,
    linked,
    removed,
    skippedExisting,
    totalInWindow: events.length,
  };
}

export function reconcileUserScheduledWorkouts(userId: string): ReconcileScheduledWorkoutsResult {
  const state = getUserState(userId);
  const res = reconcileScheduledWorkoutsWithActivities(state);
  if (res.changed) saveUserState(userId, state);
  return res;
}

export function disconnectProvider(userId: string, provider: 'icu' | 'strava') {
  const db = loadMultiUserDb();
  const state = getUserState(userId);
  const oldAthleteId = state.connections[provider]?.athleteId;
  if (oldAthleteId && db.accountIndex[`${provider}:${oldAthleteId}`] === userId) {
    delete db.accountIndex[`${provider}:${oldAthleteId}`];
  }
  state.connections[provider] = { provider, connected: false };
  if (provider === 'strava') {
    // Comply with Strava API agreement: remove cached Strava-derived activities on disconnect/deauth
    state.activities = state.activities.filter((a) => !a.isStravaDerived);
    reconcileScheduledWorkoutsWithActivities(state);
  }
  saveUserState(userId, state);
}

export function bindEmailAndPassword(
  userId: string,
  params: { email?: string; passwordHash?: string }
): StoredUserAccount {
  const db = loadMultiUserDb();
  const user = db.users[userId];
  if (!user) throw new Error('用户不存在');
  if (params.email) {
    const clean = params.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) {
      throw new Error('请输入有效的邮箱地址');
    }
    const taken = db.accountIndex[clean];
    if (taken && taken !== userId) {
      throw new Error('该邮箱已绑定到其他账号');
    }
    user.email = clean;
    user.account = clean;
    user.accountKind = 'email';
    db.accountIndex[clean] = userId;
  }
  if (params.passwordHash) {
    user.passwordHash = params.passwordHash;
  }
  saveMultiUserDb(db);
  return user;
}

export function getSafeAuthUser(user: StoredUserAccount) {
  return {
    id: user.id,
    accountMasked: maskAccount(user.email || user.account),
    emailMasked: user.email ? maskAccount(user.email) : undefined,
    hasPassword: Boolean(user.passwordHash),
    accountKind: user.accountKind,
    nickname: user.state.profile.nickname,
    createdAt: user.createdAt,
  };
}

const riderPersonaPreviewCache = new Map<string, RiderPersonaPreview>();

/**
 * Sanitized client snapshot for one authenticated user (strictly strips all encrypted tokens).
 */
export function getSafeClientState(userId: string) {
  const user = findUserById(userId);
  if (!user) throw new Error('用户不存在');
  const st = getUserState(userId);
  const dedup = dedupeScheduledWorkouts(st.scheduledWorkouts || []);
  if (dedup.removedCount > 0) {
    st.scheduledWorkouts = dedup.items;
  }
  const rec = reconcileScheduledWorkoutsWithActivities(st);
  if (dedup.removedCount > 0 || rec.changed) saveUserState(userId, st);

  let riderPersona: RiderPersonaPreview | null = null;
  if (st.activities.length > 0) {
    const empiricalPool = getEmpiricalPool();
    const personaKey = `${userId}|${st.activities.length}|${st.activities[0]?.id || ''}|${st.profile.ftp}|${st.profile.weightKg}|${st.profile.gender}|emp=${empiricalPool.length}`;
    const hit = riderPersonaPreviewCache.get(personaKey);
    if (hit) {
      riderPersona = hit;
    } else {
      const hex = buildHexagonReport({
        profile: st.profile,
        activities: st.activities,
        cohort: {
          gender: st.profile.gender || 'ALL',
          weightBand: 'ALL',
          ageGroup: 'ALL',
          province: '全国',
        },
        empiricalPool,
        isPro: st.profile.membership === 'pro' || st.profile.membership === 'pro_race',
      });
      riderPersona = {
        riderType: hex.riderType,
        riderTypeEn: hex.riderTypeEn,
        overallPercentile: hex.overallPercentile,
        overallScore: hex.overallScore,
        strengthKey: hex.strength.key,
        limiterKey: hex.limiter.key,
      };
      if (riderPersonaPreviewCache.size > 500) riderPersonaPreviewCache.clear();
      riderPersonaPreviewCache.set(personaKey, riderPersona);
    }
  }

  const cutoff365Ymd = new Date(Date.now() + 8 * 3600_000 - 364 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const annualRides = st.activities.filter((a) => a && a.date && a.date.slice(0, 10) >= cutoff365Ymd);
  const annualVolume =
    annualRides.length > 0
      ? {
          count: annualRides.length,
          hours:
            Math.round(
              (annualRides.reduce((s, a) => s + (a.movingSec || 0), 0) / 3600) * 10
            ) / 10,
          distKm: Math.round(annualRides.reduce((s, a) => s + (a.distanceKm || 0), 0)),
          elevM: Math.round(annualRides.reduce((s, a) => s + (a.elevationM || 0), 0)),
        }
      : null;
  return {
    user: getSafeAuthUser(user),
    profile: st.profile,
    isDemoData: false,
    connections: {
      icu: {
        provider: 'icu' as const,
        connected: st.connections.icu.connected,
        authType: st.connections.icu.authType,
        athleteId: st.connections.icu.athleteId,
        athleteName: st.connections.icu.athleteName,
        connectedAt: st.connections.icu.connectedAt,
        lastSyncAt: st.connections.icu.lastSyncAt,
        skippedStravaStubs: st.connections.icu.skippedStravaStubs ?? 0,
        lastFetchedCount: st.connections.icu.lastFetchedCount,
        zwiftDirectSync: st.connections.icu.zwiftDirectSync ?? null,
        garminDirectSync: st.connections.icu.garminDirectSync ?? null,
      },
      strava: {
        provider: 'strava' as const,
        connected: st.connections.strava.connected,
        athleteId: st.connections.strava.athleteId,
        athleteName: st.connections.strava.athleteName,
        scopes: st.connections.strava.scopes,
        connectedAt: st.connections.strava.connectedAt,
        lastSyncAt: st.connections.strava.lastSyncAt,
      },
    },
    stravaWritebackSettings: st.stravaWritebackSettings,
    stravaRateLimit: st.stravaRateLimit,
    writebackLogs: st.writebackLogs.slice(0, 20),
    // Strip heavy per-ride streamPreview/zoneSeconds/aiReview, internal server hashes, and >90d cpWindows
    // (~92% smaller /api/state: ~800KB -> ~65KB for a 430-ride athlete).
    // ActivityDetailModal fetches full streamPreview, cpWindows, workBlocks & aiReview on demand via /api/activities/detail,
    // and server-side radar/FTP/progress engines read full historical cpWindows directly from SQLite.
    activities: (() => {
      const cutoff90dYmd = new Date(Date.now() + 8 * 3600_000 - 90 * 86400_000)
        .toISOString()
        .slice(0, 10);
      return st.activities.map((a, idx) => {
        const compactCp: ActivityRecord['cpWindows'] = {};
        if (
          (idx < 90 || (a.date && a.date >= cutoff90dYmd)) &&
          a.cpWindows &&
          typeof a.cpWindows === 'object'
        ) {
          const keepKeys = ['5', '15', '60', '300', '600', '1200', '3600'];
          for (const k of keepKeys) {
            const hit = a.cpWindows[k];
            if (hit && hit.watts > 0) {
              compactCp[k] = {
                durationSec: hit.durationSec ?? (Number(k) || 0),
                watts: hit.watts,
                ...(hit.wKg !== undefined ? { wKg: hit.wKg } : {}),
                startSec: hit.startSec ?? 0,
                endSec: hit.endSec ?? (Number(k) || 0),
                activityDate: hit.activityDate || a.date,
                activityId: '',
                activityName: '',
              };
            }
          }
        }
        return {
          ...a,
          cpWindows: compactCp,
          workBlocks: idx < 15 && Array.isArray(a.workBlocks) ? a.workBlocks : [],
          fitSha256: undefined,
          writebackHash: undefined,
          streamPreview: undefined,
          zoneSeconds: undefined,
          aiReview: undefined,
        };
      });
    })(),
    activePlan: st.activePlan,
    scheduledWorkouts: st.scheduledWorkouts || [],
    coachChatToday: (() => {
      const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      const rawMsgs = getActiveDayCoachMessages(st.coachChat, todayCn);
      const messages = rawMsgs.map((msg) => {
        if (msg.loggedMeal && !msg.loggedMeal.items?.length) {
          const matchedMeal = (st.nutritionLogs?.[msg.loggedMeal.date] || []).find(
            (m) => m.id === msg.loggedMeal?.mealId
          );
          if (matchedMeal?.items?.length) {
            return { ...msg, loggedMeal: { ...msg.loggedMeal, items: matchedMeal.items } };
          }
        }
        return msg;
      });
      return {
        date: todayCn,
        messages,
        quota: resolveCoachChatQuota(st.coachChat, todayCn, isPro),
      };
    })(),
    coachMemory: { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) },
    coachBrain:
      st.coachBrain || st.coachMemory
        ? ensureCoachBrain(
            st.coachBrain,
            st.coachMemory,
            new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
          )
        : null,
    dismissedFatigueTriggerKeys: (st.dismissedFatigueTriggerKeys || []).slice(-40),
    activeFatigueDowngrade: st.activeFatigueDowngrade || null,
    dismissedWeeklyReportWeeks: (st.dismissedWeeklyReportWeeks || []).slice(-104),
    weeklyReportEmailOptOut: Boolean(st.weeklyReportEmailOptOut),
    dismissedDailyReportSigs: (() => {
      const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const cutoff = new Date(Date.parse(`${todayCn}T00:00:00Z`) - 14 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      return (st.dismissedDailyReportSigs || [])
        .filter((s) => typeof s === 'string' && s.slice(0, 10) >= cutoff)
        .slice(-40);
    })(),
    dailyReportEmailOptOut:
      typeof st.dailyReportEmailOptOut === 'boolean'
        ? st.dailyReportEmailOptOut
        : Boolean(st.weeklyReportEmailOptOut),
    strengthActivities: (st.strengthActivities || []).slice(0, 20),
    crossSportActivities: (st.crossSportActivities || []).slice(0, 60),
    wellnessRecent: (st.wellnessRecent || []).slice(-14),
    riderPersona,
    annualVolume,
    nutritionGoal: st.nutritionGoal || 'maintain',
    customDeficitKcal: st.customDeficitKcal ?? null,
    dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
    ...(Array.isArray(st.customFuelPantry) ? { customFuelPantry: st.customFuelPantry } : {}),
    ...(Array.isArray(st.customDailySupplements) ? { customDailySupplements: st.customDailySupplements } : {}),
    orders: st.orders.slice(0, 10),
  };
}

export function upsertStrengthActivities(
  userId: string,
  incoming: StrengthActivityRecord[]
): void {
  if (!incoming || incoming.length === 0) return;
  const st = getUserState(userId);
  const byId = new Map<string, StrengthActivityRecord>();
  for (const prev of st.strengthActivities || []) {
    if (prev && prev.id) byId.set(prev.id, prev);
  }
  for (const rec of incoming) {
    if (rec && rec.id && rec.date) byId.set(rec.id, rec);
  }
  st.strengthActivities = Array.from(byId.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 60);
  saveUserState(userId, st);
}

export function deleteStrengthActivity(userId: string, strengthId: string): boolean {
  const st = getUserState(userId);
  const prevLen = (st.strengthActivities || []).length;
  st.strengthActivities = (st.strengthActivities || []).filter((s) => s && s.id !== strengthId);
  if (st.strengthActivities.length === prevLen) return false;
  saveUserState(userId, st);
  return true;
}

export function upsertCrossSportActivities(
  userId: string,
  incoming: CrossSportActivityRecord[],
  markBackfilled = false
): void {
  const st = getUserState(userId);
  if ((!incoming || incoming.length === 0) && !markBackfilled) return;
  const byId = new Map<string, CrossSportActivityRecord>();
  for (const prev of st.crossSportActivities || []) {
    if (prev && prev.id) byId.set(prev.id, prev);
  }
  for (const rec of incoming || []) {
    if (rec && rec.id && rec.date) byId.set(rec.id, rec);
  }
  st.crossSportActivities = Array.from(byId.values())
    .sort((a, b) => {
      const dc = b.date.localeCompare(a.date);
      if (dc !== 0) return dc;
      return (b.startEpochSec || 0) - (a.startEpochSec || 0);
    })
    .slice(0, 120);
  saveUserState(userId, st);
}

export function deleteCrossSportActivity(userId: string, crossId: string): boolean {
  const st = getUserState(userId);
  const prevLen = (st.crossSportActivities || []).length;
  st.crossSportActivities = (st.crossSportActivities || []).filter((c) => c && c.id !== crossId);
  if (st.crossSportActivities.length === prevLen) return false;
  saveUserState(userId, st);
  return true;
}

export function toggleMicronutrientEntry(
  userId: string,
  dateYmd: string,
  entry: MicronutrientLogEntry
): { added: boolean; dayEntries: MicronutrientLogEntry[] } {
  const st = getUserState(userId);
  if (!st.micronutrientLogs) st.micronutrientLogs = {};
  const list = Array.isArray(st.micronutrientLogs[dateYmd]) ? [...st.micronutrientLogs[dateYmd]] : [];
  const existingIdx = list.findIndex((x) => x && x.key === entry.key);
  let added = false;
  if (existingIdx >= 0) {
    list.splice(existingIdx, 1);
  } else {
    list.push(entry);
    added = true;
  }
  st.micronutrientLogs[dateYmd] = list;
  saveUserState(userId, st);
  return { added, dayEntries: list };
}

export function upsertMicronutrientEntries(
  userId: string,
  dateYmd: string,
  incoming: MicronutrientLogEntry[]
): MicronutrientLogEntry[] {
  const st = getUserState(userId);
  if (!st.micronutrientLogs) st.micronutrientLogs = {};
  const list = Array.isArray(st.micronutrientLogs[dateYmd]) ? [...st.micronutrientLogs[dateYmd]] : [];
  for (const item of incoming) {
    const idx = list.findIndex((x) => x && x.key === item.key);
    if (idx >= 0) list[idx] = item;
    else list.push(item);
  }
  st.micronutrientLogs[dateYmd] = list;
  saveUserState(userId, st);
  return list;
}

export function updateNutritionMealLog(
  userId: string,
  dateYmd: string,
  mealId: string,
  updatedEntry: Partial<Omit<MealLogEntry, 'id' | 'date' | 'createdAt'>> & {
    items: MealLogEntry['items'];
    totalKcal: number;
    carbG: number;
    proteinG: number;
    fatG: number;
  }
): MealLogEntry | null {
  if (!mealId || !dateYmd) return null;
  const st = getUserState(userId);
  const list = st.nutritionLogs?.[dateYmd];
  if (!Array.isArray(list)) return null;
  const idx = list.findIndex((m) => m && m.id === mealId);
  if (idx < 0) return null;
  const prev = list[idx];
  const next: MealLogEntry = {
    ...prev,
    ...updatedEntry,
    id: prev.id,
    date: prev.date,
    createdAt: prev.createdAt,
  };
  list[idx] = next;
  saveUserState(userId, st);
  return next;
}

export function deleteMicronutrientEntries(
  userId: string,
  dateYmd: string,
  ids: string[]
): MicronutrientLogEntry[] {
  const st = getUserState(userId);
  if (!st.micronutrientLogs || !Array.isArray(st.micronutrientLogs[dateYmd])) return [];
  const idSet = new Set(ids);
  st.micronutrientLogs[dateYmd] = st.micronutrientLogs[dateYmd].filter((x) => x && !idSet.has(x.id));
  saveUserState(userId, st);
  return st.micronutrientLogs[dateYmd];
}

export function getDefaultCoachMemory(): CoachMemoryProfile {
  return {
    workSchedule: 'standard',
    outdoorStyle: 'feel_outdoor_structured_indoor',
    taperPreference: 'keep_sharpness',
    minHardIntervalHours: 48,
    strengthDays: [],
    allowTwoRidesPerDay: false,
    cycleSensitive: false,
    customNotes: '',
  };
}

import { computeStackedMembership } from './redeemStore.ts';
import {
  getWechatPayOrder,
  markWechatPayOrderStatus,
  upsertWechatPayOrder,
  type WechatPayOrderRecord,
} from './wechatPay.ts';

export function recordPendingWechatPayOrder(order: WechatPayOrderRecord): WechatPayOrderRecord {
  upsertWechatPayOrder(order);
  const user = findUserById(order.userId);
  if (user) {
    const st = getUserState(order.userId);
    const existingIdx = st.orders.findIndex((o) => o.orderNo === order.orderNo);
    const summary: DomesticPaymentOrder = {
      orderNo: order.orderNo,
      sku: order.sku,
      channel: 'wechat_native',
      amountYuan: order.amountYuan,
      status: 'pending',
      createdAt: order.createdAt,
    };
    if (existingIdx >= 0) st.orders[existingIdx] = summary;
    else st.orders.unshift(summary);
    st.orders = st.orders.slice(0, 50);
    saveUserState(order.userId, st);
  }
  return order;
}

export type FulfillWechatPayOrderResult =
  | {
      ok: true;
      alreadyPaid: boolean;
      order: WechatPayOrderRecord;
      userId: string;
      profile: AthleteProfile;
      extended: boolean;
    }
  | {
      ok: false;
      reason: 'order_not_found' | 'user_not_found' | 'amount_mismatch';
      error: string;
    };

/**
 * Atomically and idempotently marks a WeChat Pay order as paid and activates/extends Pro membership.
 * Safe against concurrent webhook retries + active client status polling: never double-grants Pro days.
 */
export function fulfillWechatPayOrder(params: {
  orderNo: string;
  transactionId?: string;
  payerOpenId?: string;
  paidFen?: number;
  paidAtIso?: string;
}): FulfillWechatPayOrderResult {
  const existing = getWechatPayOrder(params.orderNo);
  if (!existing) {
    return { ok: false, reason: 'order_not_found', error: `未找到微信支付订单: ${params.orderNo}` };
  }
  if (
    typeof params.paidFen === 'number' &&
    Number.isFinite(params.paidFen) &&
    params.paidFen !== existing.amountFen
  ) {
    return {
      ok: false,
      reason: 'amount_mismatch',
      error: `支付金额与订单金额不一致 (expected=${existing.amountFen}, got=${params.paidFen})`,
    };
  }
  const user = findUserById(existing.userId);
  if (!user) {
    return { ok: false, reason: 'user_not_found', error: `订单对应用户不存在: ${existing.userId}` };
  }
  const st = getUserState(existing.userId);

  if (existing.status === 'paid') {
    return {
      ok: true,
      alreadyPaid: true,
      order: existing,
      userId: existing.userId,
      profile: st.profile,
      extended: false,
    };
  }

  const paidAt = params.paidAtIso || new Date().toISOString();
  const stacked = computeStackedMembership({
    currentTier: st.profile.membership,
    currentExpiresAt: st.profile.proExpiresAt,
    addTier: existing.tier,
    addDays: existing.days,
  });

  // Persist paid status on the order record FIRST so any concurrent poll sees `paid`
  const updatedOrder =
    markWechatPayOrderStatus(existing.orderNo, {
      status: 'paid',
      paidAt,
      transactionId: params.transactionId || existing.transactionId,
      payerOpenId: params.payerOpenId || existing.payerOpenId,
      lastSyncedAt: new Date().toISOString(),
    }) || { ...existing, status: 'paid' as const, paidAt };

  st.profile.membership = stacked.membership;
  st.profile.proExpiresAt = stacked.proExpiresAt;
  const idx = st.orders.findIndex((o) => o.orderNo === existing.orderNo);
  const summary: DomesticPaymentOrder = {
    orderNo: existing.orderNo,
    sku: existing.sku,
    channel: 'wechat_native',
    amountYuan: existing.amountYuan,
    status: 'paid',
    createdAt: existing.createdAt,
    paidAt,
    ...(updatedOrder.transactionId ? { transactionId: updatedOrder.transactionId } : {}),
  };
  if (idx >= 0) st.orders[idx] = summary;
  else st.orders.unshift(summary);
  st.orders = st.orders.slice(0, 50);
  saveUserState(existing.userId, st);

  return {
    ok: true,
    alreadyPaid: false,
    order: updatedOrder,
    userId: existing.userId,
    profile: st.profile,
    extended: stacked.extended,
  };
}

export {
  MEMBERSHIP_SKUS,
  LEGACY_REDEEM_CODES,
  REDEEM_CODE_ALPHABET,
  getRedeemCodesFilePath,
  loadRedeemCodesDb,
  saveRedeemCodesDb,
  generateOneTimeCodes,
  importRedeemCodes,
  findRedeemCodeRecord,
  consumeRedeemCode,
  computeStackedMembership,
  resolveDomesticPayPolicy,
  checkRedeemRateLimit,
  recordRedeemFailure,
  resetRedeemRateLimiter,
  resetRedeemStoreCache,
  type RedeemSku,
  type RedeemCodeRecord,
  type RedeemCodesDb,
  type MembershipSkuSpec,
  type ConsumeRedeemResult,
} from './redeemStore.ts';
