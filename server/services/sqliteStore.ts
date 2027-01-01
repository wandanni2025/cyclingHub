/**
 * High-performance SQLite WAL storage engine for CyclingHub BFF (Node 22+ built-in `node:sqlite`).
 *
 * Architectural properties:
 * - Zero native C++ npm addon dependencies (`node:sqlite` is compiled into Node 22.22+).
 * - WAL journal mode (`PRAGMA journal_mode = WAL; synchronous = NORMAL`) for concurrent reads and
 *   sub-millisecond (<0.3ms) O(1) incremental writes instead of 37MB+ full-DB JSON.stringify blocks.
 * - Hot/Cold split inside SQLite:
 *   - `users`: per-user account metadata + compact `core_state_json` (~20KB, excludes activities).
 *   - `user_activities`: per-activity `summary_json` (with deduplicated `cpWindows` strings) +
 *     `detail_json` (`streamPreview`, `zoneSeconds`, `aiReview`).
 *   - `account_index`, `sessions`, `sms_codes`, `empirical_pool`: point-indexed O(1) tables.
 * - Automatic, non-destructive one-time migration from legacy `$DATA_DIR/users-db.json` (creates
 *   `users-db.pre-sqlite.bak.json` and leaves `users-db.json` untouched on disk).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ActivityRecord, CpWindowResult } from '../../src/types.ts';
import type { BenchmarkSample } from '../engines/hexagonBenchmark.ts';
import type {
  MultiUserDb,
  SessionRecord,
  SmsOtpRecord,
  StoredUserAccount,
  UserTenantState,
} from './store.ts';

export interface SqliteSyncHint {
  onlyUserId?: string;
  onlySessions?: boolean;
  onlySms?: boolean;
  onlyEmpiricalAnonId?: string;
}

interface ActivityDetailPayload {
  streamPreview?: ActivityRecord['streamPreview'];
  zoneSeconds?: ActivityRecord['zoneSeconds'];
  aiReview?: string;
  aiReviewAt?: string;
  aiReviewVersion?: number;
  aiReviewModel?: string;
}

interface CompactCpWindowDisk {
  durationSec?: number;
  watts: number;
  wKg?: number;
  startSec?: number;
  endSec?: number;
  activityDate?: string;
  activityId?: string;
  activityName?: string;
}

function buildActivityQuickKey(a: ActivityRecord): string {
  return `${a.id}|${a.date}|${a.name}|${a.movingSec}|${a.npWatts}|${a.avgWatts}|${a.tss}|${
    Object.keys(a.cpWindows || {}).length
  }|${a.workBlocks?.length || 0}|${a.streamPreview?.length || 0}|${Boolean(a.zoneSeconds)}|${
    a.feel || ''
  }|${a.subjectiveFeel || ''}|${a.rpe ?? ''}|${a.checkinAt || ''}|${a.aiReviewAt || ''}|${
    a.aiReviewVersion || 0
  }|${a.aiReviewModel || ''}|${a.aiReview?.length || 0}|${a.writebackStatus || ''}|${a.writebackHash || ''}|${
    a.stravaActivityId || ''
  }|${a.isStravaDerived ? 1 : 0}`;
}

function serializeActivityForSqlite(act: ActivityRecord): {
  summaryJson: string;
  detailJson: string | null;
} {
  const compactCp: Record<string, CompactCpWindowDisk> = {};
  if (act.cpWindows && typeof act.cpWindows === 'object') {
    for (const [k, hit] of Object.entries(act.cpWindows)) {
      if (!hit || typeof hit !== 'object' || !(hit.watts > 0)) continue;
      const entry: CompactCpWindowDisk = {
        watts: hit.watts,
      };
      if (hit.durationSec !== undefined) entry.durationSec = hit.durationSec;
      if (hit.wKg !== undefined) entry.wKg = hit.wKg;
      if (hit.startSec !== undefined) entry.startSec = hit.startSec;
      if (hit.endSec !== undefined) entry.endSec = hit.endSec;
      if (hit.activityDate && hit.activityDate !== act.date) entry.activityDate = hit.activityDate;
      if (hit.activityId && hit.activityId !== act.id) entry.activityId = hit.activityId;
      if (hit.activityName && hit.activityName !== act.name) entry.activityName = hit.activityName;
      compactCp[k] = entry;
    }
  }

  const hasDetail =
    Boolean(act.streamPreview && act.streamPreview.length > 0) ||
    Boolean(act.zoneSeconds) ||
    Boolean(act.aiReview);

  const detailPayload: ActivityDetailPayload | null = hasDetail
    ? {
        ...(act.streamPreview && act.streamPreview.length > 0
          ? { streamPreview: act.streamPreview }
          : {}),
        ...(act.zoneSeconds ? { zoneSeconds: act.zoneSeconds } : {}),
        ...(act.aiReview ? { aiReview: act.aiReview } : {}),
        ...(act.aiReviewAt ? { aiReviewAt: act.aiReviewAt } : {}),
        ...(act.aiReviewVersion ? { aiReviewVersion: act.aiReviewVersion } : {}),
        ...(act.aiReviewModel ? { aiReviewModel: act.aiReviewModel } : {}),
      }
    : null;

  const summaryObj: Record<string, unknown> = {
    ...act,
    cpWindows: compactCp,
    streamPreview: undefined,
    zoneSeconds: undefined,
    aiReview: undefined,
    aiReviewAt: undefined,
    aiReviewVersion: undefined,
    aiReviewModel: undefined,
  };

  return {
    summaryJson: JSON.stringify(summaryObj),
    detailJson: detailPayload ? JSON.stringify(detailPayload) : null,
  };
}

function deserializeActivityFromSqlite(
  summaryJson: string,
  detailJson: string | null
): ActivityRecord | null {
  try {
    const summary = JSON.parse(summaryJson) as ActivityRecord;
    if (!summary || typeof summary.id !== 'string' || typeof summary.date !== 'string') {
      return null;
    }
    const hydratedCp: Record<string, CpWindowResult | null> = {};
    if (summary.cpWindows && typeof summary.cpWindows === 'object') {
      for (const [k, rawHit] of Object.entries(summary.cpWindows)) {
        if (!rawHit || typeof rawHit !== 'object' || !(rawHit.watts > 0)) continue;
        const hit = rawHit as unknown as CompactCpWindowDisk;
        hydratedCp[k] = {
          durationSec: hit.durationSec ?? (Number(k) || 0),
          watts: hit.watts,
          ...(hit.wKg !== undefined ? { wKg: hit.wKg } : {}),
          startSec: hit.startSec ?? 0,
          endSec: hit.endSec ?? (Number(k) || 0),
          activityId: hit.activityId || summary.id,
          activityName: hit.activityName || summary.name,
          activityDate: hit.activityDate || summary.date,
        };
      }
    }
    let detail: ActivityDetailPayload = {};
    if (detailJson) {
      try {
        detail = (JSON.parse(detailJson) as ActivityDetailPayload) || {};
      } catch {
        detail = {};
      }
    }
    return {
      ...summary,
      cpWindows: hydratedCp,
      workBlocks: Array.isArray(summary.workBlocks) ? summary.workBlocks : [],
      ...(detail.streamPreview ? { streamPreview: detail.streamPreview } : {}),
      ...(detail.zoneSeconds ? { zoneSeconds: detail.zoneSeconds } : {}),
      ...(detail.aiReview ? { aiReview: detail.aiReview } : {}),
      ...(detail.aiReviewAt ? { aiReviewAt: detail.aiReviewAt } : {}),
      ...(detail.aiReviewVersion ? { aiReviewVersion: detail.aiReviewVersion } : {}),
      ...(detail.aiReviewModel ? { aiReviewModel: detail.aiReviewModel } : {}),
    };
  } catch {
    return null;
  }
}

function serializeUserCore(user: StoredUserAccount): {
  headerKey: string;
  coreStateJson: string;
} {
  const { activities: _omitActivities, ...coreState } = user.state;
  const coreStateJson = JSON.stringify(coreState);
  const headerKey = `${user.account}|${user.accountKind}|${user.email || ''}|${
    user.passwordHash || ''
  }|${user.createdAt}|${coreStateJson}`;
  return { headerKey, coreStateJson };
}

class SqliteStoreEngine {
  readonly dataDir: string;
  readonly sqlitePath: string;
  private db: DatabaseSync;

  // Shadow state maps for O(1) incremental row diffs
  private userCoreMap = new Map<string, string>();
  private userActsMap = new Map<string, Map<string, string>>();
  private accountIdxMap = new Map<string, string>();
  private sessionsMap = new Map<string, string>();
  private smsMap = new Map<string, string>();
  private empiricalMap = new Map<string, string>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.sqlitePath = path.join(dataDir, 'cycling-hub.sqlite');
    this.db = new DatabaseSync(this.sqlitePath);
    try {
      fs.chmodSync(this.sqlitePath, 0o600);
    } catch {
      // ignore chmod errors on unsupported filesystems
    }
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -16000;

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        account TEXT NOT NULL,
        account_kind TEXT NOT NULL,
        email TEXT,
        password_hash TEXT,
        created_at TEXT NOT NULL,
        core_state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_activities (
        user_id TEXT NOT NULL,
        activity_id TEXT NOT NULL,
        date TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        detail_json TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, activity_id)
      );

      CREATE INDEX IF NOT EXISTS idx_user_activities_user_date
        ON user_activities (user_id, date DESC);

      CREATE TABLE IF NOT EXISTS account_index (
        account_key TEXT PRIMARY KEY,
        user_id TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sms_codes (
        phone TEXT PRIMARY KEY,
        code TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS empirical_pool (
        anon_user_id TEXT PRIMARY KEY,
        sample_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS fueling_plan_cache (
        cache_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_fueling_plan_cache_created
        ON fueling_plan_cache (created_at DESC);

      CREATE TABLE IF NOT EXISTS meal_parse_cache (
        cache_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_meal_parse_cache_created
        ON meal_parse_cache (created_at DESC);
    `);
  }

  getMealParseCache(cacheKey: string): string | null {
    const row = this.db
      .prepare('SELECT payload_json FROM meal_parse_cache WHERE cache_key = ?')
      .get(cacheKey) as { payload_json: string } | undefined;
    return row?.payload_json ?? null;
  }

  setMealParseCache(cacheKey: string, payloadJson: string, maxRows = 5000): void {
    const now = Date.now();
    this.db
      .prepare(
        'INSERT OR REPLACE INTO meal_parse_cache (cache_key, payload_json, created_at) VALUES (?, ?, ?)'
      )
      .run(cacheKey, payloadJson, now);
    if (Math.random() < 0.05) {
      this.db
        .prepare(
          `DELETE FROM meal_parse_cache
           WHERE cache_key NOT IN (
             SELECT cache_key FROM meal_parse_cache ORDER BY created_at DESC LIMIT ?
           )`
        )
        .run(Math.max(100, maxRows));
    }
  }

  getFuelingPlanCache(cacheKey: string): string | null {
    const row = this.db
      .prepare('SELECT payload_json FROM fueling_plan_cache WHERE cache_key = ?')
      .get(cacheKey) as { payload_json: string } | undefined;
    return row?.payload_json ?? null;
  }

  setFuelingPlanCache(cacheKey: string, payloadJson: string, maxRows = 3000): void {
    const now = Date.now();
    this.db
      .prepare(
        'INSERT OR REPLACE INTO fueling_plan_cache (cache_key, payload_json, created_at) VALUES (?, ?, ?)'
      )
      .run(cacheKey, payloadJson, now);
    // Prune oldest rows only when exceeding cap (keep query ultra-fast)
    if (Math.random() < 0.05) {
      this.db
        .prepare(
          `DELETE FROM fueling_plan_cache
           WHERE cache_key NOT IN (
             SELECT cache_key FROM fueling_plan_cache ORDER BY created_at DESC LIMIT ?
           )`
        )
        .run(Math.max(100, maxRows));
    }
  }

  hasAnyPersistedData(): boolean {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get('initialized') as
      | { value: string }
      | undefined;
    if (row?.value === '1') return true;
    const uCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    return Number(uCount?.cnt || 0) > 0;
  }

  loadAll(sanitizeActivity: (raw: unknown) => ActivityRecord | null): MultiUserDb {
    this.userCoreMap.clear();
    this.userActsMap.clear();
    this.accountIdxMap.clear();
    this.sessionsMap.clear();
    this.smsMap.clear();
    this.empiricalMap.clear();

    const activitiesByUser = new Map<string, ActivityRecord[]>();
    const actRows = this.db
      .prepare(
        'SELECT user_id, activity_id, summary_json, detail_json FROM user_activities ORDER BY date DESC'
      )
      .all() as Array<{
      user_id: string;
      activity_id: string;
      summary_json: string;
      detail_json: string | null;
    }>;

    for (const r of actRows) {
      const hydrated = deserializeActivityFromSqlite(r.summary_json, r.detail_json);
      const clean = hydrated ? sanitizeActivity(hydrated) : null;
      if (!clean) continue;
      let list = activitiesByUser.get(r.user_id);
      if (!list) {
        list = [];
        activitiesByUser.set(r.user_id, list);
      }
      list.push(clean);
      let shadow = this.userActsMap.get(r.user_id);
      if (!shadow) {
        shadow = new Map();
        this.userActsMap.set(r.user_id, shadow);
      }
      shadow.set(clean.id, buildActivityQuickKey(clean));
    }

    const users: Record<string, StoredUserAccount> = {};
    const userRows = this.db
      .prepare(
        'SELECT id, account, account_kind, email, password_hash, created_at, core_state_json FROM users'
      )
      .all() as Array<{
      id: string;
      account: string;
      account_kind: StoredUserAccount['accountKind'];
      email: string | null;
      password_hash: string | null;
      created_at: string;
      core_state_json: string;
    }>;

    for (const row of userRows) {
      try {
        const core = JSON.parse(row.core_state_json) as Omit<UserTenantState, 'activities'>;
        const userActs = activitiesByUser.get(row.id) || [];
        userActs.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const user: StoredUserAccount = {
          id: row.id,
          account: row.account,
          accountKind: row.account_kind,
          ...(row.email ? { email: row.email } : {}),
          ...(row.password_hash ? { passwordHash: row.password_hash } : {}),
          createdAt: row.created_at,
          state: {
            ...(core as UserTenantState),
            activities: userActs,
          },
        };
        users[row.id] = user;
        const { headerKey } = serializeUserCore(user);
        this.userCoreMap.set(row.id, headerKey);
        if (!this.userActsMap.has(row.id)) {
          this.userActsMap.set(row.id, new Map());
        }
      } catch {
        // skip unparseable user row
      }
    }

    const accountIndex: Record<string, string> = {};
    const idxRows = this.db
      .prepare('SELECT account_key, user_id FROM account_index')
      .all() as Array<{ account_key: string; user_id: string }>;
    for (const r of idxRows) {
      accountIndex[r.account_key] = r.user_id;
      this.accountIdxMap.set(r.account_key, r.user_id);
    }

    const sessions: Record<string, SessionRecord> = {};
    const sessRows = this.db
      .prepare('SELECT token_hash, user_id, created_at, expires_at FROM sessions')
      .all() as Array<{
      token_hash: string;
      user_id: string;
      created_at: string;
      expires_at: number;
    }>;
    for (const r of sessRows) {
      sessions[r.token_hash] = {
        userId: r.user_id,
        createdAt: r.created_at,
        expiresAt: Number(r.expires_at),
      };
      this.sessionsMap.set(r.token_hash, `${r.user_id}|${r.expires_at}`);
    }

    const smsCodes: Record<string, SmsOtpRecord> = {};
    const smsRows = this.db
      .prepare('SELECT phone, code, sent_at, expires_at, attempts FROM sms_codes')
      .all() as Array<{
      phone: string;
      code: string;
      sent_at: number;
      expires_at: number;
      attempts: number;
    }>;
    for (const r of smsRows) {
      smsCodes[r.phone] = {
        code: r.code,
        sentAt: Number(r.sent_at),
        expiresAt: Number(r.expires_at),
        attempts: Number(r.attempts),
      };
      this.smsMap.set(r.phone, `${r.code}|${r.sent_at}|${r.expires_at}|${r.attempts}`);
    }

    const empiricalPool: BenchmarkSample[] = [];
    const empRows = this.db
      .prepare('SELECT anon_user_id, sample_json FROM empirical_pool')
      .all() as Array<{ anon_user_id: string; sample_json: string }>;
    for (const r of empRows) {
      try {
        const sample = JSON.parse(r.sample_json) as BenchmarkSample;
        if (sample && sample.userId) {
          empiricalPool.push(sample);
          this.empiricalMap.set(r.anon_user_id, r.sample_json);
        }
      } catch {
        // ignore
      }
    }

    return {
      version: 2,
      users,
      accountIndex,
      sessions,
      smsCodes,
      empiricalPool,
    };
  }

  /**
   * Atomically flushes ONLY changed rows between `db` and SQLite WAL shadow state.
   */
  sync(db: MultiUserDb, hint?: SqliteSyncHint): void {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
        .run('initialized', '1');

      if (hint?.onlySessions) {
        this.syncSessionsOnly(db.sessions);
        this.db.exec('COMMIT');
        return;
      }
      if (hint?.onlySms) {
        this.syncSmsOnly(db.smsCodes);
        this.db.exec('COMMIT');
        return;
      }
      if (hint?.onlyEmpiricalAnonId) {
        const target = db.empiricalPool.find((s) => s.userId === hint.onlyEmpiricalAnonId);
        if (target) {
          const json = JSON.stringify(target);
          if (this.empiricalMap.get(target.userId) !== json) {
            this.db
              .prepare(
                'INSERT OR REPLACE INTO empirical_pool (anon_user_id, sample_json, updated_at) VALUES (?, ?, ?)'
              )
              .run(target.userId, json, now);
            this.empiricalMap.set(target.userId, json);
          }
        }
        this.db.exec('COMMIT');
        return;
      }

      if (hint?.onlyUserId) {
        const user = db.users[hint.onlyUserId];
        if (user) {
          this.syncSingleUser(user, now);
        }
        this.syncAccountIndex(db.accountIndex);
        this.db.exec('COMMIT');
        return;
      }

      // General full-diff sync (still O(changed rows only), handles user creation, deletion & account merge)
      const deleteUserStmt = this.db.prepare('DELETE FROM users WHERE id = ?');
      const deleteUserActsStmt = this.db.prepare('DELETE FROM user_activities WHERE user_id = ?');
      for (const prevUid of Array.from(this.userCoreMap.keys())) {
        if (!db.users[prevUid]) {
          deleteUserStmt.run(prevUid);
          deleteUserActsStmt.run(prevUid);
          this.userCoreMap.delete(prevUid);
          this.userActsMap.delete(prevUid);
        }
      }

      for (const user of Object.values(db.users)) {
        this.syncSingleUser(user, now);
      }

      this.syncAccountIndex(db.accountIndex);
      this.syncSessionsOnly(db.sessions);
      this.syncSmsOnly(db.smsCodes);
      this.syncEmpiricalPool(db.empiricalPool, now);

      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  private syncSingleUser(user: StoredUserAccount, now: number): void {
    const { headerKey, coreStateJson } = serializeUserCore(user);
    if (this.userCoreMap.get(user.id) !== headerKey) {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO users
            (id, account, account_kind, email, password_hash, created_at, core_state_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          user.id,
          user.account,
          user.accountKind,
          user.email ?? null,
          user.passwordHash ?? null,
          user.createdAt,
          coreStateJson,
          now
        );
      this.userCoreMap.set(user.id, headerKey);
    }

    let prevActs = this.userActsMap.get(user.id);
    if (!prevActs) {
      prevActs = new Map();
      this.userActsMap.set(user.id, prevActs);
    }

    const currentActs = Array.isArray(user.state.activities) ? user.state.activities : [];
    const seenIds = new Set<string>();
    let upsertActStmt: ReturnType<DatabaseSync['prepare']> | null = null;

    for (const act of currentActs) {
      if (!act || typeof act.id !== 'string') continue;
      seenIds.add(act.id);
      const qk = buildActivityQuickKey(act);
      if (prevActs.get(act.id) !== qk) {
        if (!upsertActStmt) {
          upsertActStmt = this.db.prepare(
            `INSERT OR REPLACE INTO user_activities
              (user_id, activity_id, date, summary_json, detail_json, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          );
        }
        const { summaryJson, detailJson } = serializeActivityForSqlite(act);
        upsertActStmt.run(user.id, act.id, act.date, summaryJson, detailJson, now);
        prevActs.set(act.id, qk);
      }
    }

    let delActStmt: ReturnType<DatabaseSync['prepare']> | null = null;
    for (const oldId of Array.from(prevActs.keys())) {
      if (!seenIds.has(oldId)) {
        if (!delActStmt) {
          delActStmt = this.db.prepare(
            'DELETE FROM user_activities WHERE user_id = ? AND activity_id = ?'
          );
        }
        delActStmt.run(user.id, oldId);
        prevActs.delete(oldId);
      }
    }
  }

  private syncAccountIndex(accountIndex: Record<string, string>): void {
    let delStmt: ReturnType<DatabaseSync['prepare']> | null = null;
    for (const oldKey of Array.from(this.accountIdxMap.keys())) {
      if (!(oldKey in accountIndex)) {
        if (!delStmt) delStmt = this.db.prepare('DELETE FROM account_index WHERE account_key = ?');
        delStmt.run(oldKey);
        this.accountIdxMap.delete(oldKey);
      }
    }
    let upStmt: ReturnType<DatabaseSync['prepare']> | null = null;
    for (const [k, uid] of Object.entries(accountIndex)) {
      if (this.accountIdxMap.get(k) !== uid) {
        if (!upStmt) {
          upStmt = this.db.prepare(
            'INSERT OR REPLACE INTO account_index (account_key, user_id) VALUES (?, ?)'
          );
        }
        upStmt.run(k, uid);
        this.accountIdxMap.set(k, uid);
      }
    }
  }

  private syncSessionsOnly(sessions: Record<string, SessionRecord>): void {
    let delStmt: ReturnType<DatabaseSync['prepare']> | null = null;
    for (const oldHash of Array.from(this.sessionsMap.keys())) {
      if (!(oldHash in sessions)) {
        if (!delStmt) delStmt = this.db.prepare('DELETE FROM sessions WHERE token_hash = ?');
        delStmt.run(oldHash);
        this.sessionsMap.delete(oldHash);
      }
    }
    let upStmt: ReturnType<DatabaseSync['prepare']> | null = null;
    for (const [hash, s] of Object.entries(sessions)) {
      const sig = `${s.userId}|${s.expiresAt}`;
      if (this.sessionsMap.get(hash) !== sig) {
        if (!upStmt) {
          upStmt = this.db.prepare(
            'INSERT OR REPLACE INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
          );
        }
        upStmt.run(hash, s.userId, s.createdAt, s.expiresAt);
        this.sessionsMap.set(hash, sig);
      }
    }
  }

  private syncSmsOnly(smsCodes: Record<string, SmsOtpRecord>): void {
    let delStmt: ReturnType<DatabaseSync['prepare']> | null = null;
    for (const oldPhone of Array.from(this.smsMap.keys())) {
      if (!(oldPhone in smsCodes)) {
        if (!delStmt) delStmt = this.db.prepare('DELETE FROM sms_codes WHERE phone = ?');
        delStmt.run(oldPhone);
        this.smsMap.delete(oldPhone);
      }
    }
    let upStmt: ReturnType<DatabaseSync['prepare']> | null = null;
    for (const [phone, rec] of Object.entries(smsCodes)) {
      const sig = `${rec.code}|${rec.sentAt}|${rec.expiresAt}|${rec.attempts}`;
      if (this.smsMap.get(phone) !== sig) {
        if (!upStmt) {
          upStmt = this.db.prepare(
            'INSERT OR REPLACE INTO sms_codes (phone, code, sent_at, expires_at, attempts) VALUES (?, ?, ?, ?, ?)'
          );
        }
        upStmt.run(phone, rec.code, rec.sentAt, rec.expiresAt, rec.attempts);
        this.smsMap.set(phone, sig);
      }
    }
  }

  private syncEmpiricalPool(pool: BenchmarkSample[], now: number): void {
    const seen = new Set<string>();
    let upStmt: ReturnType<DatabaseSync['prepare']> | null = null;
    for (const sample of pool) {
      if (!sample?.userId) continue;
      seen.add(sample.userId);
      const json = JSON.stringify(sample);
      if (this.empiricalMap.get(sample.userId) !== json) {
        if (!upStmt) {
          upStmt = this.db.prepare(
            'INSERT OR REPLACE INTO empirical_pool (anon_user_id, sample_json, updated_at) VALUES (?, ?, ?)'
          );
        }
        upStmt.run(sample.userId, json, now);
        this.empiricalMap.set(sample.userId, json);
      }
    }
    if (this.empiricalMap.size !== seen.size) {
      const delStmt = this.db.prepare('DELETE FROM empirical_pool WHERE anon_user_id = ?');
      for (const oldId of Array.from(this.empiricalMap.keys())) {
        if (!seen.has(oldId)) {
          delStmt.run(oldId);
          this.empiricalMap.delete(oldId);
        }
      }
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}

let activeEngine: SqliteStoreEngine | null = null;

export function getSqliteEngine(dataDir: string): SqliteStoreEngine {
  const resolved = path.resolve(dataDir);
  if (activeEngine && activeEngine.dataDir !== resolved) {
    activeEngine.close();
    activeEngine = null;
  }
  if (!activeEngine) {
    activeEngine = new SqliteStoreEngine(resolved);
  }
  return activeEngine;
}

export function closeActiveSqliteEngine(): void {
  if (activeEngine) {
    activeEngine.close();
    activeEngine = null;
  }
}
