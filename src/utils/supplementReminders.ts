import type {
  ActivityRecord,
  CoachBrainState,
  DailyNutritionDashboard,
  MicronutrientKey,
} from '../types';

export type ReminderTiming = 'any' | 'morning' | 'evening' | 'post_ride';

export interface SmartMicroReminderItem {
  key: MicronutrientKey;
  labelZh: string;
  labelEn: string;
  defaultAmtZh: string;
  defaultAmtEn: string;
  reasonZh: string;
  reasonEn: string;
  source: 'explicit' | 'habit' | 'situational';
  factKey?: string;
}

export const ROUTINE_REMINDER_KEYS: ReadonlyArray<MicronutrientKey> = [
  'creatine',
  'vitamin_d',
  'magnesium',
  'iron',
];

const MICRO_META: Record<
  MicronutrientKey,
  {
    labelZh: string;
    labelEn: string;
    defaultAmtZh: string;
    defaultAmtEn: string;
    promptZh: string;
  }
> = {
  creatine: {
    labelZh: '肌酸',
    labelEn: 'Creatine',
    defaultAmtZh: '5g',
    defaultAmtEn: '5g',
    promptZh: '每天提醒我吃肌酸',
  },
  vitamin_d: {
    labelZh: '维D/钙',
    labelEn: 'Vit D / Ca',
    defaultAmtZh: '2000IU',
    defaultAmtEn: '2000IU',
    promptZh: '每天提醒我吃维D',
  },
  magnesium: {
    labelZh: '镁',
    labelEn: 'Magnesium',
    defaultAmtZh: '200mg',
    defaultAmtEn: '200mg',
    promptZh: '每天睡前提醒我吃镁',
  },
  iron: {
    labelZh: '铁',
    labelEn: 'Iron',
    defaultAmtZh: '1份',
    defaultAmtEn: '1 dose',
    promptZh: '每天提醒我补铁',
  },
  sodium: {
    labelZh: '钠/电解质',
    labelEn: 'Sodium',
    defaultAmtZh: '500mg',
    defaultAmtEn: '500mg',
    promptZh: '提醒我骑行补钠',
  },
  caffeine: {
    labelZh: '咖啡因',
    labelEn: 'Caffeine',
    defaultAmtZh: '100mg',
    defaultAmtEn: '100mg',
    promptZh: '提醒我骑前补咖啡因',
  },
};

export function getMicroReminderMeta(key: MicronutrientKey) {
  return (
    MICRO_META[key] || {
      labelZh: String(key || '补剂'),
      labelEn: String(key || 'Supplement'),
      defaultAmtZh: '1份',
      defaultAmtEn: '1 srv',
      promptZh: `每天提醒我吃${String(key || '补剂')}`,
    }
  );
}

export function getReminderFactKey(key: MicronutrientKey): string {
  return `diet.reminder_${key}`;
}

/**
 * Compute zero-noise, context-aware in-app supplement reminders for today.
 * Priority:
 *  1. Explicit daily reminders saved in Coach Brain (`diet.reminder_<key>` or `activeReminderKeys`)
 *  2. Known daily creatine habit (`diet.creatine_user`)
 *  3. Organic 7-day habit (>=2 distinct days logged in the past 7 days, excluding today)
 *  4. Situational trigger (salty sweater `diet.sweat_sodium` on days with >=60m / >=500kJ / indoor ride)
 * Never surfaces any item already logged today, and respects evening timing for bedtime supplements.
 */
export function buildPendingSupplementReminders(params: {
  coachBrain?: CoachBrainState | null;
  nutritionToday?: DailyNutritionDashboard | null;
  activities?: ActivityRecord[];
  todayYmd: string;
  localHour?: number;
}): SmartMicroReminderItem[] {
  const { coachBrain, nutritionToday, activities = [], todayYmd } = params;
  const hour = typeof params.localHour === 'number' ? params.localHour : new Date().getHours();

  const loggedToday = new Set<MicronutrientKey>(
    (nutritionToday?.micronutrients || []).map((e) => e.key)
  );
  const facts = coachBrain?.facts || {};
  const added = new Set<MicronutrientKey>();
  const out: SmartMicroReminderItem[] = [];

  const todayRides = activities.filter((a) => a && a.date === todayYmd);
  const hasHardOrLongToday =
    todayRides.some(
      (a) => a.movingSec >= 3600 || a.workKj >= 500 || a.countsAsQuality || a.isTrainer || a.sportType === 'VirtualRide'
    ) ||
    (nutritionToday?.dayActivities || []).some(
      (a) => a.movingSec >= 3600 || a.workKj >= 500 || a.countsAsQuality
    );

  const pushItem = (
    key: MicronutrientKey,
    source: SmartMicroReminderItem['source'],
    reasonZh: string,
    reasonEn: string,
    factKey?: string
  ) => {
    if (loggedToday.has(key) || added.has(key)) return;
    const meta = MICRO_META[key];
    if (!meta) return;
    added.add(key);
    out.push({
      key,
      labelZh: meta.labelZh,
      labelEn: meta.labelEn,
      defaultAmtZh: meta.defaultAmtZh,
      defaultAmtEn: meta.defaultAmtEn,
      reasonZh,
      reasonEn,
      source,
      factKey,
    });
  };

  // 1. Explicit reminders from Coach Brain (`diet.reminder_<key>`)
  for (const fact of Object.values(facts)) {
    if (!fact?.key?.startsWith('diet.reminder_')) continue;
    const rawKey = fact.key.slice('diet.reminder_'.length) as MicronutrientKey;
    if (!MICRO_META[rawKey]) continue;
    const timing = (fact.structuredValue?.timing as ReminderTiming | undefined) || 'any';
    if (timing === 'evening' && hour < 17) continue;
    if (timing === 'post_ride' && !hasHardOrLongToday && hour < 16) continue;
    const reasonZh =
      timing === 'evening'
        ? '睡前每日提醒'
        : timing === 'morning'
          ? '晨间每日提醒'
          : timing === 'post_ride'
            ? '练后补剂提醒'
            : '每日补剂提醒';
    const reasonEn =
      timing === 'evening'
        ? 'Evening reminder'
        : timing === 'morning'
          ? 'Morning reminder'
          : timing === 'post_ride'
            ? 'Post-ride reminder'
            : 'Daily reminder';
    pushItem(rawKey, 'explicit', reasonZh, reasonEn, fact.key);
  }

  // Also honor `activeReminderKeys` from nutritionToday in case coachBrain prop hasn't re-fetched yet
  for (const key of nutritionToday?.activeReminderKeys || []) {
    if (MICRO_META[key]) {
      pushItem(key, 'explicit', '每日补剂提醒', 'Daily reminder', getReminderFactKey(key));
    }
  }

  // 2. Known creatine user in Coach Brain (`diet.creatine_user`)
  if (facts['diet.creatine_user']) {
    pushItem(
      'creatine',
      'habit',
      '每日习惯 · 不挑时段',
      'Daily habit · any time',
      'diet.creatine_user'
    );
  }

  // 3. Organic 7-day habit (>=2 distinct days in the past 7 days excluding today)
  const days7d = nutritionToday?.recentMicronutrientDays7d || {};
  for (const key of ROUTINE_REMINDER_KEYS) {
    const count = Number(days7d[key] || 0);
    if (count < 2) continue;
    if (key === 'magnesium' && hour < 17) continue; // Bedtime supplement: only remind gently in the evening
    if (key === 'iron' && nutritionToday?.inferredIronFromMeals) continue; // Already got dietary iron from red meat today
    pushItem(
      key,
      'habit',
      `近 7 天已打卡 ${count} 天`,
      `Logged ${count}d in last 7d`
    );
  }

  // 4. Situational salty sweater reminder only after a qualifying ride today
  if (facts['diet.sweat_sodium'] && hasHardOrLongToday) {
    pushItem(
      'sodium',
      'situational',
      '高盐汗 · 今日已骑记得补钠',
      'Salty sweater · replace sodium today'
    );
  }

  return out.slice(0, 3);
}
