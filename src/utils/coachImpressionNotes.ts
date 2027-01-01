import type { CoachOpeningHook } from './coachOpeningHook';
import type { CoachBrainFact, CoachBrainState, CoachMemoryProfile } from '../types';

export interface CoachImpressionNote {
  id: string;
  tagZh: string;
  tagEn: string;
  textZh: string;
  textEn: string;
  accent?: 'warn' | 'calibrated' | 'neutral';
  deleteTarget?: { kind: 'fact' | 'correction' | 'state'; keyOrId: string };
}

const FACT_CATEGORY_TAGS: Record<CoachBrainFact['category'], [string, string]> = {
  chrono_schedule: ['生物钟', 'Schedule'],
  health_injury: ['身体特征', 'Health'],
  diet_micronutrient: ['饮食补剂', 'Nutrition'],
  strength: ['力量协同', 'Strength'],
  gear_sensor: ['装备传感', 'Sensor'],
  preference: ['骑行习惯', 'Style'],
  goal: ['目标', 'Goal'],
};

const WEEKDAY_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const WEEKDAY_EN = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function buildCoachImpressionNotes(params: {
  coachBrain?: CoachBrainState;
  coachMemory?: CoachMemoryProfile;
  load: CoachOpeningHook['load'];
  avgWeeklyHours90d: number;
}): CoachImpressionNote[] {
  const { coachBrain, coachMemory, load, avgWeeklyHours90d } = params;
  const list: CoachImpressionNote[] = [];
  const localTodayYmd = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);

  if (coachBrain) {
    for (const st of Object.values(coachBrain.activeStates || {})) {
      if (st.expiresAtDate && st.expiresAtDate < localTodayYmd) continue;
      const expShort = st.expiresAtDate ? st.expiresAtDate.slice(5) : '';
      list.push({
        id: `st_${st.stateKey}`,
        tagZh:
          st.severity === 'redline'
            ? '保护中'
            : expShort
              ? `临时 · 至 ${expShort}`
              : '当前状态',
        tagEn:
          st.severity === 'redline'
            ? 'Protected'
            : expShort
              ? `Temp · til ${expShort}`
              : 'Active',
        textZh: st.labelZh,
        textEn: st.labelEn,
        accent: st.severity === 'redline' ? 'warn' : 'neutral',
        deleteTarget: { kind: 'state', keyOrId: st.stateKey },
      });
    }
    for (const corr of (coachBrain.correctionLedger || []).filter((c) => c.active).slice(0, 4)) {
      list.push({
        id: `corr_${corr.id}`,
        tagZh: '已校准',
        tagEn: 'Calibrated',
        textZh: `${corr.verifiedTruth}（不再误判：${corr.retractedClaim}）`,
        textEn: `${corr.verifiedTruth} (retracted: ${corr.retractedClaim})`,
        accent: 'calibrated',
        deleteTarget: { kind: 'correction', keyOrId: corr.id },
      });
    }
    const sortedFacts = Object.values(coachBrain.facts || {}).sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    );
    for (const fact of sortedFacts) {
      const [tagZh, tagEn] = FACT_CATEGORY_TAGS[fact.category] || ['记忆', 'Note'];
      list.push({
        id: `fact_${fact.key}`,
        tagZh,
        tagEn,
        textZh: fact.summaryZh,
        textEn: fact.summaryEn,
        accent: 'neutral',
        deleteTarget: { kind: 'fact', keyOrId: fact.key },
      });
    }
  }

  // Fallback bridge for any unmigrated legacy coachMemory fields
  if (coachMemory) {
    if (coachMemory.strengthDays?.length && !coachBrain?.facts?.['strength.weekly_days']) {
      list.push({
        id: 'legacy_str',
        tagZh: '力量协同',
        tagEn: 'Strength',
        textZh: `常规力量日：${coachMemory.strengthDays.map((d) => WEEKDAY_ZH[d]).join('、')}`,
        textEn: `Strength days: ${coachMemory.strengthDays.map((d) => WEEKDAY_EN[d]).join(', ')}`,
        accent: 'neutral',
      });
    }
    if (coachMemory.cycleSensitive && !coachBrain?.facts?.['health.cycle_sensitive']) {
      list.push({
        id: 'legacy_cycle',
        tagZh: '身体特征',
        tagEn: 'Health',
        textZh: '生理期/黄体期体感敏感（经前 HRV 下移按正常偏移处理）',
        textEn: 'Factor in menstrual / luteal phase HRV shifts',
        accent: 'neutral',
      });
    }
    if (
      coachMemory.customNotes?.trim() &&
      !coachBrain?.facts?.['user.custom_notes'] &&
      !coachBrain?.activeStates?.['calendar_freeze']
    ) {
      list.push({
        id: 'legacy_note',
        tagZh: '骑行习惯',
        tagEn: 'Style',
        textZh: coachMemory.customNotes.trim(),
        textEn: coachMemory.customNotes.trim(),
        accent: 'neutral',
      });
    }
  }

  if (load.hasEnoughLoadHistory && avgWeeklyHours90d > 0) {
    list.push({
      id: 'auto_base',
      tagZh: '近期体能',
      tagEn: 'Recent Base',
      textZh: `近 90 天周均 ${avgWeeklyHours90d}h · 当前 CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}`,
      textEn: `90d avg ${avgWeeklyHours90d}h/wk · CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}`,
      accent: 'neutral',
    });
  }

  return list.slice(0, 10);
}
