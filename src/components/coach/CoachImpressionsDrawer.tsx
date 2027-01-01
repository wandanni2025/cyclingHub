import { useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import type { CoachBrainState, CoachMemoryProfile } from '../../types';
import {
  buildCoachImpressionNotes,
  type CoachImpressionNote,
} from '../../utils/coachImpressionNotes';

export { buildCoachImpressionNotes, type CoachImpressionNote };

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
        <form onSubmit={handleAddImpression} className="flex items-center gap-2 min-w-0">
          <input
            type="text"
            enterKeyHint="done"
            autoFocus
            value={newNoteText}
            onChange={(e) => setNewNoteText(e.target.value)}
            placeholder={pick(
              '如：周三固定练腿 / 周中 19–21 点骑台子 / 右膝敏感',
              'e.g. Lift Wednesdays / weekday rides end 9pm / sensitive right knee'
            )}
            className="flex-1 min-w-0 h-10 sm:h-8.5 px-3 rounded-xl bg-white text-[#18181B] text-[16px] sm:text-xs leading-normal focus:outline-none focus:ring-1 focus:ring-[#18181B]/20"
          />
          <button
            type="submit"
            disabled={savingNote || !newNoteText.trim()}
            className="btn-primary h-10 sm:h-8.5 px-3.5 rounded-xl text-xs font-medium shrink-0 disabled:opacity-45"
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
