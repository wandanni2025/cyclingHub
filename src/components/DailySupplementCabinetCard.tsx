import { useMemo, useState } from 'react';
import type { CustomDailySupplement } from '../types';
import { useI18n } from '../i18n';
import { analytics } from '../services/analytics';
import {
  DAILY_SUPPLEMENT_TEMPLATES,
  type DailySupplementTemplate,
} from '../utils/dailySupplements';

interface DailySupplementCabinetCardProps {
  authenticated: boolean;
  supplements: CustomDailySupplement[];
  saving?: boolean;
  onSaveList: (next: CustomDailySupplement[]) => void | Promise<void>;
  onRequireAuth?: () => void;
}

export function DailySupplementCabinetCard({
  authenticated,
  supplements,
  saving = false,
  onSaveList,
  onRequireAuth,
}: DailySupplementCabinetCardProps) {
  const { isEn, pick } = useI18n();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftDose, setDraftDose] = useState('');
  const [draftReminder, setDraftReminder] = useState(false);

  const existingIds = useMemo(() => new Set(supplements.map((s) => s.id)), [supplements]);
  const existingNames = useMemo(
    () => new Set(supplements.map((s) => s.name.trim().toLowerCase())),
    [supplements]
  );

  const availableTemplates = useMemo(
    () =>
      DAILY_SUPPLEMENT_TEMPLATES.filter(
        (tpl) =>
          !existingIds.has(tpl.id) &&
          !existingNames.has(tpl.nameZh.trim().toLowerCase()) &&
          !existingNames.has(tpl.nameEn.trim().toLowerCase())
      ),
    [existingIds, existingNames]
  );

  const activeCount = useMemo(
    () => supplements.filter((s) => s.active).length,
    [supplements]
  );

  const resetForm = () => {
    setEditingId(null);
    setDraftName('');
    setDraftDose('');
    setDraftReminder(false);
    setShowForm(false);
  };

  const ensureAuth = () => {
    if (!authenticated) {
      onRequireAuth?.();
      return false;
    }
    return true;
  };

  const handleQuickAdd = (tpl: DailySupplementTemplate) => {
    if (!ensureAuth()) return;
    const item: CustomDailySupplement = {
      id: tpl.id,
      name: isEn ? tpl.nameEn : tpl.nameZh,
      dose: isEn ? tpl.doseEn : tpl.doseZh,
      active: true,
    };
    const next = [...supplements, item];
    analytics.track('nutrition_daily_supplement_save', {
      action: 'add',
      key: item.id,
      count: next.length,
    });
    void onSaveList(next);
  };

  const handleOpenEdit = (item: CustomDailySupplement) => {
    if (!ensureAuth()) return;
    setEditingId(item.id);
    setDraftName(item.name);
    setDraftDose(item.dose);
    setDraftReminder(Boolean(item.dailyReminder));
    setShowForm(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ensureAuth()) return;
    const name = draftName.trim().slice(0, 32);
    if (!name) return;
    const dose = draftDose.trim().slice(0, 24) || (isEn ? '1 srv' : '1份');
    const existing = editingId ? supplements.find((s) => s.id === editingId) : null;
    const item: CustomDailySupplement = {
      id: existing
        ? existing.id
        : `supp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      dose,
      active: existing ? existing.active : true,
      ...(draftReminder ? { dailyReminder: true } : {}),
    };
    const next = existing
      ? supplements.map((s) => (s.id === existing.id ? item : s))
      : [...supplements, item];
    analytics.track('nutrition_daily_supplement_save', {
      action: existing ? 'edit' : 'add',
      key: item.id,
      count: next.length,
    });
    void onSaveList(next);
    resetForm();
  };

  const handleToggleActive = (item: CustomDailySupplement) => {
    if (!ensureAuth()) return;
    const next = supplements.map((s) =>
      s.id === item.id ? { ...s, active: !s.active } : s
    );
    analytics.track('nutrition_daily_supplement_save', {
      action: 'toggle_active',
      key: item.id,
      count: next.filter((s) => s.active).length,
    });
    void onSaveList(next);
  };

  const handleToggleReminder = (item: CustomDailySupplement) => {
    if (!ensureAuth()) return;
    const next = supplements.map((s) =>
      s.id === item.id ? { ...s, dailyReminder: !s.dailyReminder } : s
    );
    analytics.track('nutrition_daily_supplement_save', {
      action: 'toggle_reminder',
      key: item.id,
      count: next.filter((s) => s.active && s.dailyReminder).length,
    });
    void onSaveList(next);
  };

  const handleDelete = (item: CustomDailySupplement) => {
    if (!ensureAuth()) return;
    const next = supplements.filter((s) => s.id !== item.id);
    if (editingId === item.id) resetForm();
    analytics.track('nutrition_daily_supplement_save', {
      action: 'delete',
      key: item.id,
      count: next.length,
    });
    void onSaveList(next);
  };

  return (
    <section className="bg-white rounded-[20px] p-5 sm:p-6 space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-[#18181B]">
            {pick('日常补剂', 'Daily Supplements')}
          </h2>
          {supplements.length > 0 && (
            <span className="text-[11px] text-[#A1A1AA] num-tabular">
              {activeCount}/{supplements.length}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            if (!ensureAuth()) return;
            if (showForm && !editingId) {
              resetForm();
            } else {
              setEditingId(null);
              setDraftName('');
              setDraftDose('');
              setDraftReminder(false);
              setShowForm(true);
            }
          }}
          className="text-xs font-medium text-[#71717A] hover:text-[#18181B] transition-colors shrink-0"
        >
          {showForm && !editingId
            ? pick('收起', 'Close')
            : pick('+ 自定义补剂', '+ Custom')}
        </button>
      </div>

      {/* Quick-add Templates */}
      {availableTemplates.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {availableTemplates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              disabled={saving}
              onClick={() => handleQuickAdd(tpl)}
              className="chip-selectable px-2.5 py-1.5 rounded-lg text-xs transition-colors min-h-[34px] disabled:opacity-50"
            >
              + {isEn ? tpl.chipLabelEn : tpl.chipLabelZh}
            </button>
          ))}
        </div>
      )}

      {/* Compact Add / Edit Form */}
      {showForm && (
        <form onSubmit={handleSubmit} className="p-3.5 rounded-2xl bg-[#F7F7F5] space-y-2.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder={pick('补剂名称（如 蛋白粉）', 'Name (e.g. Whey Protein)')}
              className="sm:col-span-2 h-9 px-3 rounded-[9px] bg-white text-[#18181B] placeholder-[#A1A1AA] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
            />
            <input
              type="text"
              value={draftDose}
              onChange={(e) => setDraftDose(e.target.value)}
              placeholder={pick('剂量（如 1勺 / 300mg）', 'Dose (e.g. 1 scoop)')}
              className="h-9 px-3 rounded-[9px] bg-white text-[#18181B] placeholder-[#A1A1AA] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none text-[#52525B]">
              <button
                type="button"
                role="switch"
                aria-checked={draftReminder}
                onClick={() => setDraftReminder((v) => !v)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  draftReminder ? 'bg-[#18181B]' : 'bg-[#D4D4D8]'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    draftReminder ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </button>
              <span>{pick('每日提醒', 'Daily reminder')}</span>
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={resetForm}
                className="btn-surface h-8 px-3 rounded-lg"
              >
                {pick('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={saving || !draftName.trim()}
                className="btn-primary h-8 px-3.5 rounded-lg font-medium disabled:opacity-45"
              >
                {editingId ? pick('更新', 'Update') : pick('入柜', 'Add')}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Cabinet Items */}
      {supplements.length > 0 ? (
        <div className="divide-y divide-[#F2F2EE]">
          {supplements.map((item) => (
            <div
              key={item.id}
              className="py-2.5 flex items-center justify-between gap-2 text-xs"
            >
              <button
                type="button"
                aria-pressed={item.active}
                disabled={saving}
                onClick={() => handleToggleActive(item)}
                className="flex items-center gap-2.5 min-w-0 flex-1 text-left py-0.5 disabled:opacity-50"
              >
                <span
                  className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 text-[11px] font-semibold transition-colors ${
                    item.active
                      ? 'bg-[#18181B] text-white'
                      : 'bg-[#EFEFED] text-transparent'
                  }`}
                >
                  ✓
                </span>
                <span
                  className={`font-medium truncate ${
                    item.active ? 'text-[#18181B]' : 'text-[#A1A1AA]'
                  }`}
                >
                  {item.name}
                </span>
                <span className="text-[11px] text-[#71717A] num-tabular shrink-0">
                  {item.dose}
                </span>
              </button>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-pressed={Boolean(item.dailyReminder)}
                  disabled={saving || !item.active}
                  onClick={() => handleToggleReminder(item)}
                  className={`px-2 py-1 rounded-md text-[11px] transition-colors disabled:opacity-40 ${
                    item.active && item.dailyReminder
                      ? 'bg-[#FFF4F0] text-[#D94E1F] font-medium'
                      : 'bg-[#F4F4F0] text-[#71717A] hover:text-[#18181B]'
                  }`}
                >
                  {pick('提醒', 'Remind')}
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenEdit(item)}
                  aria-label={pick(`修改 ${item.name}`, `Edit ${item.name}`)}
                  className="w-7 h-7 flex items-center justify-center rounded-md text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F4F4F0] transition-colors"
                >
                  <svg
                    viewBox="0 0 16 16"
                    className="w-3 h-3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M11.3 2.5a1.5 1.5 0 0 1 2.2 2.2L5.4 12.8l-3 .8.8-3 8.1-8.1Z" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(item)}
                  aria-label={pick(`删除 ${item.name}`, `Delete ${item.name}`)}
                  className="w-7 h-7 flex items-center justify-center rounded-md text-[#A1A1AA] hover:text-[#D94E1F] hover:bg-[#FEF2F0] transition-colors leading-none"
                >
                  ×
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-3 text-xs text-[#71717A]">
          {pick('暂未添加日常补剂', 'No daily supplements yet')}
        </div>
      )}
    </section>
  );
}
