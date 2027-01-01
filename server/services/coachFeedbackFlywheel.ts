/**
 * Coach C Online Implicit Negative-Feedback & Trust-Signal Auto-Capture Flywheel.
 *
 * Automatically captures high-signal real-world friction ("打脸信号") without nagging users for ratings:
 *  1. `calendar_receipt_undo` — user clicked Undo on Coach C's calendar schedule card
 *  2. `calendar_rapid_delete_or_move` — user deleted/moved a `today_coach` workout within 15m of creation
 *  3. `meal_or_supplement_undo` — user undid Coach C's meal / strength / micronutrient auto-log
 *  4. `verbal_pushback_or_retraction` — user verbally corrected or pushed back on Coach C's claim/plan
 *
 * Persists anonymized structured records to `<DATA_DIR>/coach-feedback-flywheel.jsonl` (bounded ring buffer)
 * so `server/evals/` can turn real production misses directly into regression cases.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getServerConfig } from '../config/env.ts';

export type CoachImplicitSignalKind =
  | 'calendar_receipt_undo'
  | 'calendar_rapid_delete_or_move'
  | 'meal_or_supplement_undo'
  | 'verbal_pushback_or_retraction';

export interface CoachImplicitFeedbackRecord {
  id: string;
  timestamp: string;
  userHash: string;
  signalKind: CoachImplicitSignalKind;
  surface: 'daily_chat' | 'calendar' | 'nutrition';
  userPrompt?: string;
  priorCoachReply?: string;
  detail?: string;
  meta?: Record<string, unknown>;
}

const MAX_FLYWHEEL_RECORDS = 1200;

const VERBAL_PUSHBACK_RE =
  /(?:不对|不是这个意思|搞错了|算错了|说错了|看错了|并没有|乱排|别改我|不要改我|别动我|不要动我|没让你(?:改|排)|太蠢|不准|胡说|瞎说|没记不代表|我没记餐|心率(?:带)?没传|其实是\s*\d+|负荷.{0,6}(?:太少|太多|偏少|偏多)|这周别碰|wrong|not\s+what\s+i\s+meant|stop\s+changing\s+my|didn'?t\s+ask\s+you\s+to\s+schedule)/i;

export function detectVerbalPushbackSignal(userMessage: string): {
  matched: boolean;
  triggerPhrase: string | null;
} {
  const msg = String(userMessage || '').trim();
  if (!msg) return { matched: false, triggerPhrase: null };
  const m = msg.match(VERBAL_PUSHBACK_RE);
  return {
    matched: Boolean(m),
    triggerPhrase: m ? m[0] : null,
  };
}

function resolveFlywheelFilePath(): string {
  const dataDir = process.env.DATA_DIR || getServerConfig().dataDir;
  return path.join(dataDir, 'coach-feedback-flywheel.jsonl');
}

function hashUserId(userId: string): string {
  return crypto.createHash('sha256').update(String(userId || 'anon')).digest('hex').slice(0, 12);
}

export function recordCoachImplicitFeedback(params: {
  userId: string;
  signalKind: CoachImplicitSignalKind;
  surface: CoachImplicitFeedbackRecord['surface'];
  userPrompt?: string;
  priorCoachReply?: string;
  detail?: string;
  meta?: Record<string, unknown>;
}): CoachImplicitFeedbackRecord | null {
  try {
    const filePath = resolveFlywheelFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const rec: CoachImplicitFeedbackRecord = {
      id: `fb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      userHash: hashUserId(params.userId),
      signalKind: params.signalKind,
      surface: params.surface,
      ...(params.userPrompt ? { userPrompt: String(params.userPrompt).slice(0, 320) } : {}),
      ...(params.priorCoachReply ? { priorCoachReply: String(params.priorCoachReply).slice(0, 480) } : {}),
      ...(params.detail ? { detail: String(params.detail).slice(0, 200) } : {}),
      ...(params.meta ? { meta: params.meta } : {}),
    };
    fs.appendFileSync(filePath, `${JSON.stringify(rec)}\n`, 'utf-8');

    // Periodic ring-buffer compaction (~1 in 40 writes) so file stays small
    if (Math.random() < 0.025) {
      compactFlywheelIfNeeded(filePath);
    }
    return rec;
  } catch {
    return null;
  }
}

function compactFlywheelIfNeeded(filePath: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const lines = fs
      .readFileSync(filePath, 'utf-8')
      .split('\n')
      .filter((l) => l.trim().length > 0);
    if (lines.length > MAX_FLYWHEEL_RECORDS) {
      const kept = lines.slice(-MAX_FLYWHEEL_RECORDS);
      fs.writeFileSync(filePath, `${kept.join('\n')}\n`, 'utf-8');
    }
  } catch {
    // Non-critical telemetry maintenance
  }
}

export function readCapturedCoachFeedbackCases(limit = 50): CoachImplicitFeedbackRecord[] {
  try {
    const filePath = resolveFlywheelFilePath();
    if (!fs.existsSync(filePath)) return [];
    const lines = fs
      .readFileSync(filePath, 'utf-8')
      .split('\n')
      .filter((l) => l.trim().length > 0);
    return lines
      .slice(-Math.max(1, limit))
      .map((line) => {
        try {
          return JSON.parse(line) as CoachImplicitFeedbackRecord;
        } catch {
          return null;
        }
      })
      .filter((x): x is CoachImplicitFeedbackRecord => Boolean(x));
  } catch {
    return [];
  }
}

export function summarizeCoachFeedbackFlywheel(): {
  totalCaptured: number;
  bySignalKind: Record<CoachImplicitSignalKind, number>;
  recentSamples: CoachImplicitFeedbackRecord[];
} {
  const all = readCapturedCoachFeedbackCases(MAX_FLYWHEEL_RECORDS);
  const bySignalKind: Record<CoachImplicitSignalKind, number> = {
    calendar_receipt_undo: 0,
    calendar_rapid_delete_or_move: 0,
    meal_or_supplement_undo: 0,
    verbal_pushback_or_retraction: 0,
  };
  for (const r of all) {
    if (r.signalKind in bySignalKind) {
      bySignalKind[r.signalKind]++;
    }
  }
  return {
    totalCaptured: all.length,
    bySignalKind,
    recentSamples: all.slice(-10),
  };
}
