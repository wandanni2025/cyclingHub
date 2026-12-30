import { useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import type { CoachOpeningHook } from '../../utils/coachOpeningHook';
import type { CoachBrainFact, CoachBrainState, CoachMemoryProfile } from '../../types';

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

  if (coachBrain) {
    for (const st of Object.values(coachBrain.activeStates || {})) {
      list.push({
        id: `st_${st.stateKey}`,
        tagZh: st.severity === 'redline' ? '保护中' : '当前状态',
        tagEn: st.severity === 'redline' ? 'Protected' : 'Active',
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
  } else if (coachMemory) {
    if (coachMemory.strengthDays?.length) {
      list.push({
        id: 'legacy_str',
        tagZh: '力量协同',
        tagEn: 'Strength',
        textZh: `常规力量日：${coachMemory.strengthDays.map((d) => WEEKDAY_ZH[d]).join('、')}`,
        textEn: `Strength days: ${coachMemory.strengthDays.map((d) => WEEKDAY_EN[d]).join(', ')}`,
        accent: 'neutral',
      });
    }
    if (coachMemory.cycleSensitive) {
      list.push({
        id: 'legacy_cycle',
        tagZh: '身体特征',
        tagEn: 'Health',
        textZh: '生理期/黄体期体感敏感（经前 HRV 下移按正常偏移处理）',
        textEn: 'Factor in menstrual / luteal phase HRV shifts',
        accent: 'neutral',
      });
    }
    if (coachMemory.customNotes?.trim()) {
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

interface CoachImpressionsDrawerProps {
  notes: CoachImpressionNote[];
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onError: (msg: string | null) => void;
}

export function CoachImpressionsDrawer({
  notes,
  onBrainUpdated,
  onMemoryUpdated,
  onError,
}: CoachImpressionsDrawerProps) {
  const { isEn, pick } = useI18n();
  const [addingNote, setAddingNote] = useState(false);
  const [newNoteText, setNewNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  const handleAddImpression = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newNoteText.trim();
    if (!clean || savingNote) return;
    setSavingNote(true);
    onError(null);
    try {
      const res = await apiClient.addCoachBrainItem(clean);
      analytics.track('coach_impression_add', { charLen: clean.length });
      onBrainUpdated?.(res.coachBrain);
      if (res.coachMemory) onMemoryUpdated?.(res.coachMemory);
      setNewNoteText('');
      setAddingNote(false);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('添加印象失败', 'Failed to save note.'));
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteImpression = async (note: CoachImpressionNote) => {
    if (!note.deleteTarget || deletingNoteId) return;
    setDeletingNoteId(note.id);
    onError(null);
    try {
      const res = await apiClient.deleteCoachBrainItem(note.deleteTarget);
      analytics.track('coach_impression_delete', { kind: note.deleteTarget.kind });
      onBrainUpdated?.(res.coachBrain);
      if (res.coachMemory) onMemoryUpdated?.(res.coachMemory);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('删除记忆失败', 'Failed to remove note.'));
    } finally {
      setDeletingNoteId(null);
    }
  };

  return (
    <div className="p-4 rounded-2xl bg-[#F7F7F5] space-y-2.5 text-xs">
      {notes.length > 0 && (
        <div className="space-y-1.5">
          {notes.map((note) => (
            <div
              key={note.id}
              className="rounded-xl bg-white px-3 py-2 flex items-start justify-between gap-2.5"
            >
              <div className="flex items-start gap-2 min-w-0">
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-medium shrink-0 mt-0.5 ${
                    note.accent === 'warn'
                      ? 'bg-[#FFF4F0] text-[#D94E1F]'
                      : note.accent === 'calibrated'
                        ? 'bg-[#EEFDF3] text-[#15803D]'
                        : 'bg-[#F4F4F0] text-[#71717A]'
                  }`}
                >
                  {isEn ? note.tagEn : note.tagZh}
                </span>
                <span className="text-[#27272A] leading-relaxed">
                  {isEn ? note.textEn : note.textZh}
                </span>
              </div>
              {note.deleteTarget && (
                <button
                  type="button"
                  disabled={deletingNoteId === note.id}
                  onClick={() => handleDeleteImpression(note)}
                  aria-label={pick('忘掉这条印象', 'Forget this note')}
                  className="text-[#A1A1AA] hover:text-[#B42318] transition-colors px-1 leading-none text-sm shrink-0 disabled:opacity-40"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {addingNote ? (
        <form onSubmit={handleAddImpression} className="flex items-center gap-2">
          <input
            type="text"
            autoFocus
            value={newNoteText}
            onChange={(e) => setNewNoteText(e.target.value)}
            placeholder={pick(
              '如：周三固定练腿 / 周中 19–21 点骑台子 / 右膝敏感',
              'e.g. Lift Wednesdays / weekday rides end 9pm / sensitive right knee'
            )}
            className="flex-1 min-w-0 h-8.5 px-3 rounded-xl bg-white text-[#18181B] text-xs focus:outline-none focus:ring-1 focus:ring-[#18181B]/20"
          />
          <button
            type="submit"
            disabled={savingNote || !newNoteText.trim()}
            className="btn-primary h-8.5 px-3.5 rounded-xl text-xs font-medium shrink-0 disabled:opacity-45"
          >
            {savingNote ? pick('保存中…', 'Saving…') : pick('保存', 'Save')}
          </button>
          <button
            type="button"
            onClick={() => {
              setAddingNote(false);
              setNewNoteText('');
            }}
            className="h-8.5 px-2 text-xs text-[#71717A] hover:text-[#18181B] shrink-0"
          >
            {pick('取消', 'Cancel')}
          </button>
        </form>
      ) : (
        <div className="pt-0.5">
          <button
            type="button"
            onClick={() => setAddingNote(true)}
            className="btn-surface h-8 px-3 rounded-xl text-xs font-medium text-[#52525B] hover:text-[#18181B]"
          >
            {pick('+ 印象', '+ Note')}
          </button>
        </div>
      )}
    </div>
  );
}
