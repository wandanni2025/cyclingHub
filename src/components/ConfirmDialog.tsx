import { useEffect, useId, useRef } from 'react';
import { useI18n } from '../i18n';
import {
  safeCloseDialog,
  safeShowModal,
  useDialogCompatOutsideDismiss,
} from '../utils/dialogCompat';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmTone?: 'primary' | 'emerald' | 'amber';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Native <dialog> modal in Swiss Editorial Light styling.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel,
  confirmTone = 'primary',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { pick } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const resolvedConfirm = confirmLabel ?? pick('确认执行', 'Confirm');
  const resolvedCancel = cancelLabel ?? pick('取消', 'Cancel');

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) safeShowModal(dialog);
    else safeCloseDialog(dialog);
  }, [open]);

  useDialogCompatOutsideDismiss(ref, open, onCancel);

  useEffect(() => {
    const dialog = ref.current;
    if (
      !dialog ||
      typeof HTMLDialogElement === 'undefined' ||
      'closedBy' in HTMLDialogElement.prototype
    ) {
      return;
    }
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) onCancel();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, [onCancel]);

  const toneClass =
    confirmTone === 'amber'
      ? 'btn-primary'
      : 'btn-primary';

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as any)}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      onClose={() => {
        if (open) onCancel();
      }}
      className="m-auto w-[min(92vw,31rem)] rounded-[22px] border-0 bg-white p-0 text-[#18181B] shadow-2xl"
    >
      <div className="px-6 pt-5 pb-4 border-b border-[#F2F2EE] flex items-center justify-between gap-4">
        <h1 id={titleId} className="text-base font-semibold text-[#18181B] tracking-tight">
          {title}
        </h1>
        <button
          type="button"
          onClick={onCancel}
          aria-label={pick('关闭弹窗', 'Close dialog')}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors"
        >
          ✕
        </button>
      </div>
      <div className="px-6 py-5 text-sm text-[#71717A] space-y-3 leading-relaxed">{children}</div>
      <div className="px-6 py-4 border-t border-[#F2F2EE] bg-[#F7F7F5] flex items-center justify-end gap-2">
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          className="px-4 py-2 rounded-lg text-sm text-[#71717A] hover:text-[#18181B] hover:bg-[#ECECE7] transition-colors"
        >
          {resolvedCancel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={`px-4 py-2 rounded-[10px] text-sm font-medium disabled:opacity-50 ${toneClass}`}
        >
          {busy ? pick('处理中...', 'Working...') : resolvedConfirm}
        </button>
      </div>
    </dialog>
  );
}
