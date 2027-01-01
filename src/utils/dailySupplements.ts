/**
 * Pure Custom Daily Supplement Cabinet helpers.
 * Zero React imports so it runs identically in browser UI, server routes, and Node tests.
 */
import type {
  BuiltinMicronutrientKey,
  CustomDailySupplement,
  MicronutrientKey,
  MicronutrientLogEntry,
} from '../types.ts';

export const MAX_DAILY_SUPPLEMENTS = 30;

export interface DailySupplementTemplate {
  id: string;
  nameZh: string;
  nameEn: string;
  doseZh: string;
  doseEn: string;
  chipLabelZh: string;
  chipLabelEn: string;
}

export const DAILY_SUPPLEMENT_TEMPLATES: ReadonlyArray<DailySupplementTemplate> = [
  {
    id: 'magnesium',
    nameZh: '镁',
    nameEn: 'Magnesium',
    doseZh: '300mg',
    doseEn: '300mg',
    chipLabelZh: '镁 (300mg)',
    chipLabelEn: 'Magnesium (300mg)',
  },
  {
    id: 'fish_oil',
    nameZh: '鱼油 Omega-3',
    nameEn: 'Fish Oil Omega-3',
    doseZh: '2粒',
    doseEn: '2 caps',
    chipLabelZh: '鱼油 Omega-3 (2粒)',
    chipLabelEn: 'Fish Oil Omega-3 (2 caps)',
  },
  {
    id: 'vitamin_d',
    nameZh: '维生素 D3',
    nameEn: 'Vitamin D3',
    doseZh: '2000IU',
    doseEn: '2000IU',
    chipLabelZh: '维生素 D3 (2000IU)',
    chipLabelEn: 'Vitamin D3 (2000IU)',
  },
  {
    id: 'creatine',
    nameZh: '肌酸',
    nameEn: 'Creatine',
    doseZh: '5g',
    doseEn: '5g',
    chipLabelZh: '肌酸 (5g)',
    chipLabelEn: 'Creatine (5g)',
  },
  {
    id: 'iron',
    nameZh: '铁剂',
    nameEn: 'Iron',
    doseZh: '1粒',
    doseEn: '1 cap',
    chipLabelZh: '铁剂 (1粒)',
    chipLabelEn: 'Iron (1 cap)',
  },
  {
    id: 'sodium',
    nameZh: '电解质盐丸',
    nameEn: 'Electrolyte Salt Tabs',
    doseZh: '1粒',
    doseEn: '1 cap',
    chipLabelZh: '电解质盐丸',
    chipLabelEn: 'Electrolyte Salt Tabs',
  },
  {
    id: 'coq10',
    nameZh: '辅酶 Q10',
    nameEn: 'CoQ10',
    doseZh: '1粒',
    doseEn: '1 cap',
    chipLabelZh: '辅酶 Q10',
    chipLabelEn: 'CoQ10',
  },
];

const BUILTIN_SUPPLEMENT_LABELS: Record<
  BuiltinMicronutrientKey,
  { nameZh: string; nameEn: string; doseZh: string; doseEn: string }
> = {
  sodium: { nameZh: '电解质盐丸', nameEn: 'Electrolyte Salt Tabs', doseZh: '500mg', doseEn: '500mg' },
  iron: { nameZh: '铁剂', nameEn: 'Iron', doseZh: '1粒', doseEn: '1 cap' },
  magnesium: { nameZh: '镁', nameEn: 'Magnesium', doseZh: '300mg', doseEn: '300mg' },
  vitamin_d: { nameZh: '维生素 D3', nameEn: 'Vitamin D3', doseZh: '2000IU', doseEn: '2000IU' },
  creatine: { nameZh: '肌酸', nameEn: 'Creatine', doseZh: '5g', doseEn: '5g' },
  caffeine: { nameZh: '咖啡因', nameEn: 'Caffeine', doseZh: '100mg', doseEn: '100mg' },
};

export const BUILTIN_MICRONUTRIENT_KEY_SET = new Set<string>(Object.keys(BUILTIN_SUPPLEMENT_LABELS));

export function isValidSupplementKey(raw: unknown): raw is string {
  const s = String(raw || '').trim();
  return s.length > 0 && s.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(s);
}

export function sanitizeDailySupplement(raw: unknown): CustomDailySupplement | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawId = String(obj.id || '').trim().slice(0, 64);
  const id = isValidSupplementKey(rawId)
    ? rawId
    : `supp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const name = String(obj.name || '').trim().slice(0, 32);
  if (!name) return null;
  const dose = String(obj.dose || '').trim().slice(0, 24) || '1份';
  const active = obj.active === undefined ? true : Boolean(obj.active);
  const dailyReminder = Boolean(obj.dailyReminder);
  return {
    id,
    name,
    dose,
    active,
    ...(dailyReminder ? { dailyReminder: true } : {}),
  };
}

export function sanitizeDailySupplements(raw: unknown): CustomDailySupplement[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CustomDailySupplement[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_DAILY_SUPPLEMENTS) break;
    const item = sanitizeDailySupplement(entry);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/**
 * Resolves a user's effective daily supplement cabinet:
 * - If `saved` is explicitly an array (even empty `[]`), always honor it verbatim.
 * - If `saved` is undefined (never configured), auto-migrate any distinct keys previously
 *   logged in `micronutrientLogs` so returning users never lose their active supplements;
 *   otherwise return `[]` so new users see a clean empty -> add-to-cabinet funnel.
 */
export function resolveEffectiveDailySupplements(
  saved: CustomDailySupplement[] | undefined,
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]> | null,
  locale: 'zh' | 'en' = 'zh'
): CustomDailySupplement[] {
  if (Array.isArray(saved)) {
    return sanitizeDailySupplements(saved);
  }
  if (!micronutrientLogs || typeof micronutrientLogs !== 'object') {
    return [];
  }
  const latestByKey = new Map<string, { label?: string; amountText?: string; date: string }>();
  const sortedDates = Object.keys(micronutrientLogs).sort();
  for (const d of sortedDates) {
    const entries = micronutrientLogs[d];
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      if (!e || !isValidSupplementKey(e.key)) continue;
      latestByKey.set(e.key, {
        label: e.label,
        amountText: e.amountText,
        date: d,
      });
    }
  }
  const migrated: CustomDailySupplement[] = [];
  for (const [key, info] of latestByKey.entries()) {
    if (migrated.length >= MAX_DAILY_SUPPLEMENTS) break;
    const tpl = DAILY_SUPPLEMENT_TEMPLATES.find((t) => t.id === key);
    const builtin = BUILTIN_SUPPLEMENT_LABELS[key as BuiltinMicronutrientKey];
    const name =
      (tpl ? (locale === 'en' ? tpl.nameEn : tpl.nameZh) : undefined) ||
      (builtin ? (locale === 'en' ? builtin.nameEn : builtin.nameZh) : undefined) ||
      info.label?.trim() ||
      key;
    const dose =
      info.amountText?.trim() ||
      (tpl ? (locale === 'en' ? tpl.doseEn : tpl.doseZh) : undefined) ||
      (builtin ? (locale === 'en' ? builtin.doseEn : builtin.doseZh) : undefined) ||
      (locale === 'en' ? '1 srv' : '1份');
    migrated.push({
      id: key,
      name: name.slice(0, 32),
      dose: dose.slice(0, 24),
      active: true,
    });
  }
  return migrated;
}

export function getSupplementDisplayMeta(
  key: MicronutrientKey,
  locale: 'zh' | 'en' = 'zh',
  supplements?: CustomDailySupplement[]
): { name: string; dose: string } {
  const custom = supplements?.find((s) => s.id === key);
  if (custom) {
    return { name: custom.name, dose: custom.dose };
  }
  const tpl = DAILY_SUPPLEMENT_TEMPLATES.find((t) => t.id === key);
  if (tpl) {
    return {
      name: locale === 'en' ? tpl.nameEn : tpl.nameZh,
      dose: locale === 'en' ? tpl.doseEn : tpl.doseZh,
    };
  }
  const builtin = BUILTIN_SUPPLEMENT_LABELS[key as BuiltinMicronutrientKey];
  if (builtin) {
    return {
      name: locale === 'en' ? builtin.nameEn : builtin.nameZh,
      dose: locale === 'en' ? builtin.doseEn : builtin.doseZh,
    };
  }
  return {
    name: String(key || '').slice(0, 32),
    dose: locale === 'en' ? '1 srv' : '1份',
  };
}
