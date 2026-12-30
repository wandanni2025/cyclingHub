/**
 * Silent Specialist Plugin Registry & Standardized Global Memory Write-Back Helpers.
 * Architectural invariant: Plugins own ZERO private memory. Every insight/state produced by
 * nutrition, strength, ride-review, or flex-schedule flows back into `st.coachBrain` via `CoachMemoryOp[]`.
 */
import type {
  ActivityRecord,
  CoachMemoryOp,
  DailyNutritionDashboard,
  MealLogEntry,
  StrengthActivityRecord,
} from '../../../src/types.ts';
import type { AthleteDossier } from '../brain/athleteDossier.ts';
import {
  analyzeRideBiomechanics,
  scanNutritionAndMicronutrientSignals,
} from '../brain/diagnostics.ts';

function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

/**
 * Plugin: Nutrition -> scans multi-day meal logs & emits global memory write-backs
 * (e.g. 10-day zero-red-meat iron watch, post-big-ride glycogen depletion episode).
 */
export function buildNutritionPluginMemoryOps(params: {
  todayYmd: string;
  weightKg: number;
  gender?: 'M' | 'F';
  activities: ActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  todayDashboard?: DailyNutritionDashboard | null;
  dossier: AthleteDossier;
}): CoachMemoryOp[] {
  const ops: CoachMemoryOp[] = [];
  const signals = scanNutritionAndMicronutrientSignals(params);

  if (signals.ironDeficiencyWatch) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.zero_red_meat_iron_watch',
      category: 'diet_micronutrient',
      summaryZh: '近期减脂三餐偏清一色鸡胸/蛋奶、几乎无红肉，叠加同瓦心率偏高，需重点留意补铁/铁蛋白',
      summaryEn: 'Recent lean-cut meals lack red meat alongside elevated HR-at-watts — monitor iron/ferritin',
      confidence: 'inferred',
      sourcePlugin: 'plugin:nutrition',
    });
    ops.push({
      op: 'set_active_state',
      stateKey: 'micronutrient_iron_watch',
      labelZh: '隐性缺铁观察（建议每周补 2–3 次瘦牛肉/鸭血/猪肝，错开咖啡浓茶）',
      labelEn: 'Iron/ferritin watch (add 2-3x/wk lean beef/liver, separate from coffee/tea)',
      severity: 'adjust',
      expiresAtDate: addDaysYmd(params.todayYmd, 7),
      sourcePlugin: 'plugin:nutrition',
    });
  }
  if (signals.glycogenDepletionLikely && signals.glycogenEvidenceZh) {
    ops.push({
      op: 'append_episode',
      date: params.todayYmd,
      tag: 'nutrition',
      summary: `[nutrition] ${signals.glycogenEvidenceZh.slice(0, 100)}`,
      sourcePlugin: 'plugin:nutrition',
    });
  }
  return ops;
}

/**
 * Plugin: Ride Review -> checks biomechanics (cadence collapse & L/R knee unloading)
 * and emits global memory write-backs + next-day knee check-in hook.
 */
export function buildRideReviewPluginMemoryOps(params: {
  activity: ActivityRecord;
  todayYmd: string;
  dossier: AthleteDossier;
}): CoachMemoryOp[] {
  const ops: CoachMemoryOp[] = [];
  const bio = analyzeRideBiomechanics({
    activity: params.activity,
    dossier: params.dossier,
  });
  if (bio.lrAlertKind && bio.lrBalancePct !== null) {
    ops.push({
      op: 'append_episode',
      date: params.activity.date,
      tag: 'ride',
      summary: `[ride-review] 骑行「${params.activity.name}」L/R 平衡 ${bio.lrBalancePct}%（${
        bio.lrAlertKind === 'unloading' ? '右腿明显卸载' : '代偿超载预警'
      }）`,
      sourcePlugin: 'plugin:ride-review',
    });
    ops.push({
      op: 'set_active_state',
      stateKey: 'injury_knee_protect',
      labelZh: `左右平衡异常保护（L/R ${bio.lrBalancePct}% · 建议 ≥90rpm 低阻观察）`,
      labelEn: `L/R imbalance guard (${bio.lrBalancePct}% — spin ≥90rpm low torque)`,
      severity: 'redline',
      expiresAtDate: addDaysYmd(params.todayYmd, 4),
      sourcePlugin: 'plugin:ride-review',
    });
    ops.push({
      op: 'set_followup_hook',
      followUp: {
        targetDate: addDaysYmd(params.todayYmd, 1),
        priority: 10,
        eyebrowZh: '左右平衡预警 · 护膝跟进',
        eyebrowEn: 'L/R Balance Alert · Knee Check',
        questionZh: `昨天那场右腿左右平衡掉到了 ${bio.lrBalancePct}%（平时约 50%），今早起床下楼膝盖或大腿有没有任何不适？`,
        questionEn: `Your L/R balance shifted to ${bio.lrBalancePct}% yesterday (norm ~50%). Any knee or quad discomfort walking downstairs today?`,
        chipsZh: ['膝盖没感，正常练', '确实有点微酸，先保护两天', '昨天传感器歪了没事'],
        chipsEn: ['Knee feels fine', 'Slightly sore — protect 2 days', 'Sensor glitch, all good'],
        sourcePlugin: 'plugin:ride-review',
      },
    });
  }
  return ops;
}

/**
 * Plugin: Strength -> turns synced ICU/Strava strength sessions into global DOMS awareness.
 */
export function buildStrengthSyncPluginMemoryOps(params: {
  strengthActivities: StrengthActivityRecord[];
  todayYmd: string;
}): CoachMemoryOp[] {
  const ops: CoachMemoryOp[] = [];
  const latest = params.strengthActivities?.[0];
  if (!latest || latest.focus === 'upper_core') return ops;
  const diffDays = Math.round(
    (Date.parse(`${params.todayYmd}T00:00:00Z`) - Date.parse(`${latest.date}T00:00:00Z`)) / 86_400_000
  );
  if (diffDays >= 0 && diffDays <= 1) {
    ops.push({
      op: 'append_episode',
      date: latest.date,
      tag: 'strength',
      summary: `[strength] 同步到下肢/全身力量课「${latest.name}」(${latest.durationMin}m)`,
      sourcePlugin: 'plugin:strength',
    });
    ops.push({
      op: 'set_active_state',
      stateKey: 'lower_body_doms',
      labelZh: `近期下肢力量 DOMS 保护（${latest.date.slice(5)} ${latest.name}）`,
      labelEn: `Recent lower-body strength DOMS window (${latest.date.slice(5)})`,
      severity: 'adjust',
      expiresAtDate: addDaysYmd(latest.date, 2),
      sourcePlugin: 'plugin:strength',
    });
  }
  return ops;
}
