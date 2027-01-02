/**
 * Strava API Agreement (2024–2026) Hard AI/LLM Isolation Compliance Helpers.
 *
 * Architectural guarantee:
 * - Activities with `isStravaDerived === true` (pure Strava API source with no non-Strava
 *   primary source such as Intervals.icu native sync or uploaded .FIT) MUST NEVER be serialized
 *   into any external LLM prompt, context, embedding, or RAG payload.
 * - Dual-bound merged activities (ICU/.FIT primary + Strava link) carry `isStravaDerived === false`
 *   and remain fully eligible for coaching features without impacting primary users.
 * - Public health payload omits all internal LLM provider / model identifiers.
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CrossSportActivityRecord,
  DailyNutritionDashboard,
  OutdoorWorkBlock,
} from '../../src/types.ts';
import type { ServerConfig } from '../config/env.ts';

export const DETERMINISTIC_POWER_MODEL = 'deterministic-power-engine';
export const DETERMINISTIC_NUTRITION_MODEL = 'deterministic-nutrition-engine';

export function isStravaDerivedActivity(
  activity: Pick<ActivityRecord, 'isStravaDerived'> | null | undefined
): boolean {
  return Boolean(activity && activity.isStravaDerived === true);
}

/**
 * Strips all pure Strava API activities (`isStravaDerived === true`) before any LLM prompt
 * serialization, while retaining Intervals.icu, .FIT upload, and dual-bound merged activities.
 */
export function filterLlmEligibleActivities(
  activities: ActivityRecord[] | null | undefined
): ActivityRecord[] {
  if (!Array.isArray(activities)) return [];
  return activities.filter((a) => Boolean(a) && !a.isStravaDerived);
}

/**
 * Strips all Strava-derived multi-sport (run/swim/other) records before any LLM prompt or tool context
 * serialization, while retaining native Intervals.icu, Garmin/COROS, and rider-logged chat sessions.
 */
export function filterLlmEligibleCrossSport(
  items: CrossSportActivityRecord[] | null | undefined
): CrossSportActivityRecord[] {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => Boolean(item) && !item.isStravaDerived && item.source !== 'strava');
}

/**
 * True when an athlete has synced activities and EVERY single one is pure Strava API-derived.
 * Used to short-circuit LLM endpoints cleanly onto deterministic mathematical/physiological paths.
 */
export function hasOnlyStravaActivities(
  activities: ActivityRecord[] | null | undefined
): boolean {
  if (!Array.isArray(activities) || activities.length === 0) return false;
  return activities.every((a) => Boolean(a) && a.isStravaDerived === true);
}

export function hasAnyStravaActivity(
  activities: ActivityRecord[] | null | undefined
): boolean {
  if (!Array.isArray(activities) || activities.length === 0) return false;
  return activities.some((a) => Boolean(a) && a.isStravaDerived === true);
}

/**
 * Strips ride-derived episodic entries and ride-telemetry facts from a CoachBrainState copy
 * before sending to an external LLM for pure-Strava users, guaranteeing zero indirect leakage
 * of Strava activity names/watts/HR while keeping user-entered preferences, diet, and strength.
 */
export function sanitizeCoachBrainForLlm(
  brain: CoachBrainState | null | undefined,
  stripRideDerived: boolean
): CoachBrainState | null | undefined {
  if (!brain || !stripRideDerived) return brain;
  const RIDE_SOURCE_PLUGINS = new Set([
    'plugin:subjective-feel',
    'plugin:ride-review',
    'plugin:biomechanics',
    'plugin:power-profile',
  ]);
  const cleanFacts: CoachBrainState['facts'] = {};
  for (const [k, fact] of Object.entries(brain.facts || {})) {
    if (!fact) continue;
    if (RIDE_SOURCE_PLUGINS.has(fact.sourcePlugin) || k.startsWith('ride.') || k.startsWith('biomech.')) {
      continue;
    }
    cleanFacts[k] = fact;
  }
  const cleanTimeline = Array.isArray(brain.episodicTimeline)
    ? brain.episodicTimeline.filter(
        (ep) =>
          ep &&
          ep.tag !== 'ride' &&
          !RIDE_SOURCE_PLUGINS.has(ep.sourcePlugin) &&
          !ep.summary.startsWith('[feel]')
      )
    : [];
  const cleanPendingFollowUp =
    brain.pendingFollowUp && brain.pendingFollowUp.kind === 'ride_checkin'
      ? null
      : brain.pendingFollowUp;
  return {
    ...brain,
    facts: cleanFacts,
    episodicTimeline: cleanTimeline,
    pendingFollowUp: cleanPendingFollowUp,
  };
}

/**
 * Returns a copy of a DailyNutritionDashboard with pure Strava activities removed from
 * `dayActivities` so zero Strava activity names/NP/kJ ever enter nutrition LLM prompts.
 */
export function sanitizeDashboardForLlm(
  dashboard: DailyNutritionDashboard
): DailyNutritionDashboard {
  const dayActs = Array.isArray(dashboard.dayActivities) ? dashboard.dayActivities : [];
  if (!dayActs.some((a) => Boolean(a?.isStravaDerived))) {
    return dashboard;
  }
  const eligibleDayActs = dayActs.filter((a) => a && !a.isStravaDerived);
  const eligibleKj = Math.round(
    eligibleDayActs.reduce((sum, a) => sum + (Number(a.workKj) || 0), 0)
  );
  return {
    ...dashboard,
    dayActivities: eligibleDayActs,
    budget: {
      ...dashboard.budget,
      trainingKj: eligibleDayActs.length > 0 ? eligibleKj : 0,
    },
  };
}

export interface DeterministicRideSummaryInput {
  name?: string;
  avgWatts?: number;
  npWatts: number;
  intensityFactor: number;
  tss: number;
  workKj: number;
  movingSec?: number;
  elevationM?: number;
  decouplingPct?: number | null;
  weightKg?: number;
  ftp?: number;
  stimulusClass: string;
  countsAsQuality?: boolean;
  workBlocks?: OutdoorWorkBlock[];
  blockSummary?: string;
  isStravaDerived?: boolean;
}

/**
 * 100% deterministic physiological/power rule engine for concise ride summaries.
 * Used for Strava description writebacks and any `isStravaDerived === true` activity.
 * Performs ZERO external network or LLM calls.
 */
export function buildDeterministicRideSummaryOneLiner(
  summary: DeterministicRideSummaryInput,
  locale: 'zh' | 'en' = 'zh'
): { text: string; model: string; live: false; deterministicOnly: true } {
  const isEn = locale === 'en';
  const np = Math.max(0, Math.round(Number(summary.npWatts) || 0));
  const intensityFactor = Number.isFinite(Number(summary.intensityFactor))
    ? Number(summary.intensityFactor)
    : 0;
  const tss = Math.max(0, Math.round(Number(summary.tss) || 0));
  const kj = Math.max(0, Math.round(Number(summary.workKj) || 0));
  const durMin = Math.max(0, Math.round((Number(summary.movingSec) || 0) / 60));
  const weightKg = Number(summary.weightKg) || 0;
  const wKg = np > 0 && weightKg >= 35 ? (np / weightKg).toFixed(2) : null;
  const decoup =
    summary.decouplingPct !== null &&
    summary.decouplingPct !== undefined &&
    Number.isFinite(Number(summary.decouplingPct))
      ? Math.round(Number(summary.decouplingPct) * 10) / 10
      : null;
  const blocks = Array.isArray(summary.workBlocks) ? summary.workBlocks : [];
  const hasQuality = Boolean(summary.countsAsQuality) || intensityFactor >= 0.82;
  const isLong = durMin >= 150 || kj >= 1800;
  const isShortEasy = durMin > 0 && durMin < 55 && intensityFactor > 0 && intensityFactor < 0.72;
  const isClimb =
    summary.stimulusClass === 'vo2_climb' ||
    (Number(summary.elevationM) >= 900 && durMin > 0);
  const topBlock =
    blocks.length > 0
      ? blocks.reduce((best, b) => (b.durationSec > best.durationSec ? b : best), blocks[0])
      : null;
  const topBlockStr = topBlock
    ? `${Math.max(1, Math.round(topBlock.durationSec / 60))}m@${
        topBlock.pctFtp ? `${Math.round(topBlock.pctFtp)}%` : `${Math.round(topBlock.avgWatts)}W`
      }`
    : '';

  if (isEn) {
    const metricBits: string[] = [];
    if (np > 0) metricBits.push(`NP ${np}W${wKg ? ` (${wKg} W/kg)` : ''}`);
    if (intensityFactor > 0) metricBits.push(`IF ${intensityFactor.toFixed(2)}`);
    if (tss > 0) metricBits.push(`TSS ${tss}`);
    const metricsText = metricBits.join(' · ');

    if (hasQuality) {
      const workTag =
        blocks.length > 0
          ? `${blocks.length} effort${blocks.length > 1 ? 's' : ''}${topBlockStr ? ` (top ${topBlockStr})` : ''}`
          : summary.blockSummary || 'quality block';
      const driftNote =
        decoup !== null
          ? Math.abs(decoup) <= 5
            ? ` · drift ${decoup}%`
            : ` · drift ${decoup}% (fuel earlier)`
          : '';
      return {
        text: `${metricsText ? `${metricsText} · ` : ''}${workTag}${driftNote} — refuel carbs & spin easy tomorrow.`,
        model: DETERMINISTIC_POWER_MODEL,
        live: false,
        deterministicOnly: true,
      };
    }

    if (isLong) {
      const driftNote =
        decoup !== null
          ? Math.abs(decoup) <= 5
            ? ` · steady ${decoup}% Pw:Hr drift`
            : ` · ${decoup}% Pw:Hr drift late`
          : '';
      return {
        text: `Long endurance (${durMin}m${kj > 0 ? `, ${kj} kJ` : ''})${metricsText ? ` · ${metricsText}` : ''}${driftNote}.`,
        model: DETERMINISTIC_POWER_MODEL,
        live: false,
        deterministicOnly: true,
      };
    }

    if (isClimb) {
      return {
        text: `Climbing stimulus${summary.elevationM ? ` (+${Math.round(summary.elevationM)}m)` : ''}${metricsText ? ` · ${metricsText}` : ''}${topBlockStr ? ` · key ${topBlockStr}` : ''}.`,
        model: DETERMINISTIC_POWER_MODEL,
        live: false,
        deterministicOnly: true,
      };
    }

    if (isShortEasy || summary.stimulusClass === 'recovery') {
      return {
        text: `Active recovery spin (${durMin > 0 ? `${durMin}m` : `${kj} kJ`}${metricsText ? ` · ${metricsText}` : ''}) — low fatigue cost.`,
        model: DETERMINISTIC_POWER_MODEL,
        live: false,
        deterministicOnly: true,
      };
    }

    const driftNote =
      decoup !== null
        ? Math.abs(decoup) <= 5
          ? ` · Pw:Hr drift ${decoup}% (solid base)`
          : ` · Pw:Hr drift ${decoup}%`
        : ' — steady aerobic base work.';
    return {
      text: `${metricsText || `${kj} kJ aerobic session`}${driftNote}`,
      model: DETERMINISTIC_POWER_MODEL,
      live: false,
      deterministicOnly: true,
    };
  }

  // Chinese deterministic summary
  const zhBits: string[] = [];
  if (np > 0) zhBits.push(`NP ${np}W${wKg ? ` (${wKg}W/kg)` : ''}`);
  if (intensityFactor > 0) zhBits.push(`IF ${intensityFactor.toFixed(2)}`);
  if (tss > 0) zhBits.push(`TSS ${tss}`);
  const zhMetrics = zhBits.join(' · ');

  if (hasQuality) {
    const workTag =
      blocks.length > 0
        ? `完成 ${blocks.length} 段核心做功${topBlockStr ? `（最长 ${topBlockStr}）` : ''}`
        : summary.blockSummary
          ? `核心段 ${summary.blockSummary}`
          : '高质量强度刺激';
    const driftNote =
      decoup !== null
        ? Math.abs(decoup) <= 5
          ? `，解耦 ${decoup}% 控制平稳`
          : `，后程解耦 ${decoup}%`
        : '';
    return {
      text: `${zhMetrics ? `${zhMetrics}，` : ''}${workTag}${driftNote}；及时补碳，明天安排轻松恢复。`,
      model: DETERMINISTIC_POWER_MODEL,
      live: false,
      deterministicOnly: true,
    };
  }

  if (isLong) {
    const driftNote =
      decoup !== null
        ? Math.abs(decoup) <= 5
          ? `，有氧解耦 ${decoup}% 耐力扎实`
          : `，后程解耦 ${decoup}% 建议更早补碳水电解质`
        : '';
    return {
      text: `长距离有氧 ${durMin}m${kj > 0 ? ` (${kj} kJ)` : ''}${zhMetrics ? ` · ${zhMetrics}` : ''}${driftNote}。`,
      model: DETERMINISTIC_POWER_MODEL,
      live: false,
      deterministicOnly: true,
    };
  }

  if (isClimb) {
    return {
      text: `爬坡刺激${summary.elevationM ? ` +${Math.round(summary.elevationM)}m` : ''}${zhMetrics ? ` · ${zhMetrics}` : ''}${topBlockStr ? ` · 核心段 ${topBlockStr}` : ''}。`,
      model: DETERMINISTIC_POWER_MODEL,
      live: false,
      deterministicOnly: true,
    };
  }

  if (isShortEasy || summary.stimulusClass === 'recovery') {
    return {
      text: `轻松排酸恢复骑（${durMin > 0 ? `${durMin}m` : `${kj} kJ`}${zhMetrics ? ` · ${zhMetrics}` : ''}），恢复代价低。`,
      model: DETERMINISTIC_POWER_MODEL,
      live: false,
      deterministicOnly: true,
    };
  }

  const driftNote =
    decoup !== null
      ? Math.abs(decoup) <= 5
        ? `，有氧解耦 ${decoup}% 稳定性良好。`
        : `，有氧解耦 ${decoup}%，注意水盐补给。`
      : '，稳健有氧底座积累。';
  return {
    text: `${zhMetrics || `${kj} kJ 有氧骑行`}${driftNote}`,
    model: DETERMINISTIC_POWER_MODEL,
    live: false,
    deterministicOnly: true,
  };
}

/**
 * Builds the public `/api/health` payload with zero internal AI/LLM vendor or model disclosure.
 */
export function buildPublicHealthPayload(params: {
  cfg: ServerConfig;
  stravaAtCapacity: boolean;
  clientCountry?: string;
  mockPayEnabled: boolean;
  uptimeSec?: number;
}) {
  const { cfg, stravaAtCapacity, clientCountry, mockPayEnabled } = params;
  return {
    ok: true,
    status: 'healthy' as const,
    region: cfg.deployRegion,
    deployRegion: cfg.deployRegion,
    uptimeSec: Math.max(0, Math.round(params.uptimeSec ?? process.uptime())),
    ...(clientCountry ? { clientCountry } : {}),
    oauth: {
      icuConfigured: Boolean(cfg.icuClientId && cfg.icuClientSecret),
      icuClientId: cfg.icuClientId || undefined,
      stravaConfigured: Boolean(cfg.stravaClientId && cfg.stravaClientSecret),
      stravaClientId: cfg.stravaClientId || undefined,
      stravaAtCapacity,
      stravaAthleteLimit: cfg.stravaAthleteLimit < 100_000 ? cfg.stravaAthleteLimit : null,
      overseasRelayEnabled: Boolean(cfg.overseasRelayUrl),
      localDevCredentialsAvailable: Boolean(
        cfg.localDevIcuApiKey || cfg.localDevStravaRefreshToken || cfg.localDevStravaAccessToken
      ),
    },
    membership: {
      paymentMode: cfg.realDomesticPayConfigured ? 'direct_pay' : 'mbd_redeem',
      wechatPayEnabled: Boolean(cfg.wechatPay?.configured),
      wechatPayPromoActive: Boolean(cfg.wechatPay?.promoActive),
      mockPayEnabled,
      mbdStoreUrl: cfg.mbd.storeUrl || undefined,
      mbdUrls: {
        pro_race: cfg.mbd.urls.pro_race || undefined,
        pro_month: cfg.mbd.urls.pro_month || undefined,
        pro_quarter: cfg.mbd.urls.pro_quarter || undefined,
        pro_year: cfg.mbd.urls.pro_year || undefined,
      },
    },
  };
}
