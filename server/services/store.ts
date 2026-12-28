/**
 * Persistent local JSON datastore for CyclingHub BFF (server/data/db.json, gitignored).
 * Designed with clean repository interfaces so swapping to PostgreSQL in production is 1:1.
 *
 * Includes realistic non-Strava seed rides so the Hexagon Radar, Outdoor Work-Blocks,
 * Riduck Writeback preview, and AI Race Plan work immediately on first launch while
 * clearly marking seed vs user-synced data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ActivityRecord,
  AthleteProfile,
  StravaWritebackSettings,
  StravaWritebackTemplate,
  TrainingPlan,
} from '../../src/types.ts';
import type { BenchmarkSample } from '../engines/hexagonBenchmark.ts';
import { encryptSecret, decryptSecret } from './tokenVault.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '..', 'data');
const dbFile = path.join(dataDir, 'db.json');

export interface StoredConnection {
  provider: 'icu' | 'strava';
  connected: boolean;
  authType?: 'oauth' | 'api_key';
  athleteId?: string;
  athleteName?: string;
  scopes?: string;
  encryptedAccessToken?: string;
  encryptedRefreshToken?: string;
  expiresAt?: number; // epoch seconds
  connectedAt?: string;
  lastSyncAt?: string;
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
  channel: 'alipay_f2f' | 'wechat_native' | 'redeem';
  amountYuan: number;
  status: 'pending' | 'paid';
  createdAt: string;
  paidAt?: string;
}

export interface DbState {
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
  empiricalPool: BenchmarkSample[];
  activePlan: TrainingPlan | null;
  orders: DomesticPaymentOrder[];
  usedRedeemCodes: string[];
}

function buildSeedActivities(): ActivityRecord[] {
  const now = new Date();
  const fmt = (daysAgo: number) => {
    const d = new Date(now.getTime() - daysAgo * 86400000);
    return d.toISOString().slice(0, 10);
  };

  return [
    {
      id: 'seed_climb_01',
      name: '周末长坡爬坡拉练（示例 · Garmin 经 ICU 同步）',
      date: fmt(2),
      sportType: 'Ride',
      originProvider: 'icu_garmin',
      isStravaDerived: false,
      stravaActivityId: 'demo_strava_1001',
      movingSec: 8940, // 2h29m
      distanceKm: 64.2,
      elevationM: 1260,
      avgWatts: 172,
      npWatts: 196,
      intensityFactor: 0.91,
      tss: 198,
      workKj: 1538,
      avgHr: 158,
      decouplingPct: 3.6,
      cpWindows: {
        '5': { durationSec: 5, watts: 645, startSec: 1820, endSec: 1825, activityId: 'seed_climb_01', activityDate: fmt(2), activityName: '周末长坡爬坡拉练' },
        '15': { durationSec: 15, watts: 560, startSec: 1820, endSec: 1835, activityId: 'seed_climb_01', activityDate: fmt(2), activityName: '周末长坡爬坡拉练' },
        '30': { durationSec: 30, watts: 445, startSec: 2210, endSec: 2240, activityId: 'seed_climb_01', activityDate: fmt(2), activityName: '周末长坡爬坡拉练' },
        '60': { durationSec: 60, watts: 358, startSec: 2210, endSec: 2270, activityId: 'seed_climb_01', activityDate: fmt(2), activityName: '周末长坡爬坡拉练' },
        '300': { durationSec: 300, watts: 268, startSec: 3200, endSec: 3500, activityId: 'seed_climb_01', activityDate: fmt(2), activityName: '周末长坡爬坡拉练' },
        '1200': { durationSec: 1200, watts: 226, startSec: 3100, endSec: 4300, activityId: 'seed_climb_01', activityDate: fmt(2), activityName: '周末长坡爬坡拉练' },
        '2700': { durationSec: 2700, watts: 204, startSec: 2800, endSec: 5500, activityId: 'seed_climb_01', activityDate: fmt(2), activityName: '周末长坡爬坡拉练' },
        '3600': { durationSec: 3600, watts: 196, startSec: 2400, endSec: 6000, activityId: 'seed_climb_01', activityDate: fmt(2), activityName: '周末长坡爬坡拉练' },
      },
      workBlocks: [
        {
          startSec: 2180,
          endSec: 2900,
          durationSec: 720,
          avgWatts: 214,
          pctFtp: 99.5,
          weightedWatts: 220,
          avgHr: 168,
          maxHr: 179,
          avgCadence: 80,
          elevationGainM: 285,
          avgGradePct: 6.4,
          kind: '爬坡高强度段',
          score: 713,
          placement: 'fresh',
        },
        {
          startSec: 3200,
          endSec: 3560,
          durationSec: 360,
          avgWatts: 256,
          pctFtp: 119.1,
          weightedWatts: 261,
          avgHr: 176,
          maxHr: 184,
          avgCadence: 77,
          elevationGainM: 172,
          avgGradePct: 7.9,
          kind: '爬坡高强度段',
          score: 510,
          placement: 'mid',
        },
        {
          startSec: 5400,
          endSec: 6180,
          durationSec: 780,
          avgWatts: 206,
          pctFtp: 95.8,
          weightedWatts: 211,
          avgHr: 171,
          maxHr: 181,
          avgCadence: 75,
          elevationGainM: 310,
          avgGradePct: 6.8,
          kind: '爬坡高强度段',
          score: 716,
          placement: 'late',
        },
      ],
      stimulusClass: 'vo2_climb',
      countsAsQuality: true,
      writebackStatus: 'idle',
    },
    {
      id: 'seed_endurance_02',
      name: '周中 Zwift 有氧耐力 90m（示例 · Zwift 经 ICU）',
      date: fmt(5),
      sportType: 'VirtualRide',
      originProvider: 'icu_zwift',
      isStravaDerived: false,
      stravaActivityId: 'demo_strava_1002',
      movingSec: 5400,
      distanceKm: 52.5,
      elevationM: 320,
      avgWatts: 152,
      npWatts: 156,
      intensityFactor: 0.73,
      tss: 79,
      workKj: 821,
      avgHr: 141,
      decouplingPct: 2.1,
      cpWindows: {
        '300': { durationSec: 300, watts: 172, startSec: 1200, endSec: 1500, activityId: 'seed_endurance_02', activityDate: fmt(5), activityName: '周中 Zwift 有氧耐力 90m' },
        '1200': { durationSec: 1200, watts: 162, startSec: 1000, endSec: 2200, activityId: 'seed_endurance_02', activityDate: fmt(5), activityName: '周中 Zwift 有氧耐力 90m' },
        '3600': { durationSec: 3600, watts: 155, startSec: 900, endSec: 4500, activityId: 'seed_endurance_02', activityDate: fmt(5), activityName: '周中 Zwift 有氧耐力 90m' },
      },
      workBlocks: [],
      stimulusClass: 'endurance',
      countsAsQuality: false,
      writebackStatus: 'written',
    },
    {
      id: 'seed_threshold_03',
      name: '高驰 COROS 3×15m 甜区阈值（示例 · COROS 经 ICU）',
      date: fmt(8),
      sportType: 'Ride',
      originProvider: 'icu_coros',
      isStravaDerived: false,
      movingSec: 4800,
      distanceKm: 44.0,
      elevationM: 410,
      avgWatts: 184,
      npWatts: 194,
      intensityFactor: 0.90,
      tss: 108,
      workKj: 883,
      avgHr: 161,
      decouplingPct: 3.1,
      cpWindows: {
        '60': { durationSec: 60, watts: 318, startSec: 900, endSec: 960, activityId: 'seed_threshold_03', activityDate: fmt(8), activityName: '高驰 3×15m 甜区阈值' },
        '1200': { durationSec: 1200, watts: 215, startSec: 1100, endSec: 2300, activityId: 'seed_threshold_03', activityDate: fmt(8), activityName: '高驰 3×15m 甜区阈值' },
      },
      workBlocks: [
        {
          startSec: 900,
          endSec: 1800,
          durationSec: 900,
          avgWatts: 205,
          pctFtp: 95.3,
          weightedWatts: 207,
          avgHr: 164,
          maxHr: 171,
          avgCadence: 88,
          elevationGainM: 120,
          avgGradePct: 3.1,
          kind: '阈值/节奏段',
          score: 817,
          placement: 'fresh',
        },
        {
          startSec: 2100,
          endSec: 3000,
          durationSec: 900,
          avgWatts: 208,
          pctFtp: 96.7,
          weightedWatts: 210,
          avgHr: 167,
          maxHr: 174,
          avgCadence: 87,
          elevationGainM: 135,
          avgGradePct: 3.4,
          kind: '阈值/节奏段',
          score: 842,
          placement: 'mid',
        },
      ],
      stimulusClass: 'tempo_threshold',
      countsAsQuality: true,
      writebackStatus: 'idle',
    },
  ];
}

function defaultState(): DbState {
  return {
    profile: {
      id: 'local_rider_1',
      nickname: '骑行者',
      gender: 'F',
      ageGroup: '30-39',
      weightKg: 54,
      province: '浙江',
      ftp: 215,
      membership: 'free',
      proExpiresAt: null,
    },
    connections: {
      icu: { provider: 'icu', connected: false },
      strava: { provider: 'strava', connected: false },
    },
    stravaWritebackSettings: {
      enabled: true,
      template: 'detailed',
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
    activities: buildSeedActivities(),
    empiricalPool: [],
    activePlan: null,
    orders: [],
    usedRedeemCodes: [],
  };
}

let cachedState: DbState | null = null;

export function loadDb(): DbState {
  if (cachedState) return cachedState;
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(dbFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(dbFile, 'utf-8'));
      cachedState = { ...defaultState(), ...parsed };
      return cachedState!;
    } catch {
      // fall through to recreate clean store
    }
  }
  cachedState = defaultState();
  saveDb(cachedState);
  return cachedState;
}

export function saveDb(state: DbState): void {
  cachedState = state;
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${dbFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, dbFile);
}

export function saveConnectionTokens(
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
  const db = loadDb();
  db.connections[provider] = {
    provider,
    connected: true,
    authType: tokens.authType || db.connections[provider]?.authType || 'oauth',
    athleteId: tokens.athleteId || db.connections[provider]?.athleteId,
    athleteName: tokens.athleteName || db.connections[provider]?.athleteName,
    scopes: tokens.scopes || db.connections[provider]?.scopes,
    encryptedAccessToken: encryptSecret(tokens.accessToken),
    encryptedRefreshToken: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : db.connections[provider]?.encryptedRefreshToken,
    expiresAt: tokens.expiresAt ?? db.connections[provider]?.expiresAt,
    connectedAt: db.connections[provider]?.connectedAt || new Date().toISOString(),
    lastSyncAt: db.connections[provider]?.lastSyncAt,
  };
  saveDb(db);
}

export function readConnectionTokens(provider: 'icu' | 'strava'): {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  athleteId?: string;
  authType: 'oauth' | 'api_key';
} | null {
  const db = loadDb();
  const conn = db.connections[provider];
  if (!conn?.connected || !conn.encryptedAccessToken) return null;
  return {
    accessToken: decryptSecret(conn.encryptedAccessToken),
    refreshToken: conn.encryptedRefreshToken ? decryptSecret(conn.encryptedRefreshToken) : '',
    expiresAt: conn.expiresAt || 0,
    athleteId: conn.athleteId,
    authType: conn.authType || 'oauth',
  };
}

/**
 * Merge newly synced real activities into DB:
 * - Automatically strips demo seed activities (`seed_*`) on first real activity.
 * - Deduplicates overlapping rides across ICU & Strava by (date + movingSec ±8% + distanceKm ±5%),
 *   always prioritizing non-Strava source (icu or fit_upload) for benchmark eligibility while
 *   keeping stravaActivityId attached for Riduck writeback!
 */
export function upsertRealActivities(incoming: ActivityRecord[]): { added: number; updated: number; totalReal: number } {
  const db = loadDb();
  const existingReal = db.activities.filter((a) => !a.id.startsWith('seed_'));
  let added = 0;
  let updated = 0;

  for (const act of incoming) {
    const byId = existingReal.findIndex((e) => e.id === act.id);
    if (byId >= 0) {
      existingReal[byId] = {
        ...existingReal[byId],
        ...act,
        writebackStatus: existingReal[byId].writebackStatus || act.writebackStatus,
        writebackHash: existingReal[byId].writebackHash || act.writebackHash,
      };
      updated++;
      continue;
    }

    // Cross-platform dedup fingerprint: same date, similar moving time & distance
    const dupIdx = existingReal.findIndex((e) => {
      if (e.date !== act.date) return false;
      const durDiff = Math.abs(e.movingSec - act.movingSec) / Math.max(60, Math.min(e.movingSec, act.movingSec));
      const distDiff =
        e.distanceKm > 1 && act.distanceKm > 1
          ? Math.abs(e.distanceKm - act.distanceKm) / Math.max(1, Math.min(e.distanceKm, act.distanceKm))
          : 0;
      return durDiff <= 0.08 && distDiff <= 0.06;
    });

    if (dupIdx >= 0) {
      const prev = existingReal[dupIdx];
      // Prefer richer stream / non-Strava source while retaining stravaActivityId link for writeback
      const incomingHasRicherStreams = Object.keys(act.cpWindows || {}).length > Object.keys(prev.cpWindows || {}).length;
      if (prev.isStravaDerived && !act.isStravaDerived) {
        existingReal[dupIdx] = {
          ...act,
          stravaActivityId: prev.stravaActivityId || act.stravaActivityId,
          cpWindows: incomingHasRicherStreams ? act.cpWindows : prev.cpWindows,
          workBlocks: act.workBlocks.length > 0 ? act.workBlocks : prev.workBlocks,
        };
      } else {
        existingReal[dupIdx] = {
          ...prev,
          stravaActivityId: prev.stravaActivityId || act.stravaActivityId,
          cpWindows: incomingHasRicherStreams ? act.cpWindows : prev.cpWindows,
          workBlocks: prev.workBlocks.length > 0 ? prev.workBlocks : act.workBlocks,
        };
      }
      updated++;
    } else {
      existingReal.push(act);
      added++;
    }
  }

  existingReal.sort((a, b) => b.date.localeCompare(a.date));
  if (existingReal.length > 0) {
    db.activities = existingReal;
  }
  saveDb(db);
  return { added, updated, totalReal: existingReal.length };
}

export function disconnectProvider(provider: 'icu' | 'strava') {
  const db = loadDb();
  db.connections[provider] = { provider, connected: false };
  saveDb(db);
}

/**
 * Sanitized client snapshot (strictly strips all encrypted tokens before sending to browser).
 */
export function getSafeClientState() {
  const db = loadDb();
  const hasRealActivities = db.activities.some((a) => !a.id.startsWith('seed_'));
  return {
    profile: db.profile,
    isDemoData: !hasRealActivities,
    connections: {
      icu: {
        provider: 'icu',
        connected: db.connections.icu.connected,
        authType: db.connections.icu.authType,
        athleteId: db.connections.icu.athleteId,
        athleteName: db.connections.icu.athleteName,
        connectedAt: db.connections.icu.connectedAt,
        lastSyncAt: db.connections.icu.lastSyncAt,
      },
      strava: {
        provider: 'strava',
        connected: db.connections.strava.connected,
        athleteId: db.connections.strava.athleteId,
        athleteName: db.connections.strava.athleteName,
        scopes: db.connections.strava.scopes,
        connectedAt: db.connections.strava.connectedAt,
        lastSyncAt: db.connections.strava.lastSyncAt,
      },
    },
    stravaWritebackSettings: db.stravaWritebackSettings,
    stravaRateLimit: db.stravaRateLimit,
    writebackLogs: db.writebackLogs.slice(0, 20),
    activities: db.activities,
    activePlan: db.activePlan,
    orders: db.orders.slice(0, 10),
  };
}
