import { useEffect, useId, useRef } from 'react';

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
  confirmLabel = '确认执行',
  cancelLabel = '取消',
  confirmTone = 'primary',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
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
      ? 'bg-[#D94E1F] hover:bg-[#BF4117] text-white'
      : 'bg-[#111214] hover:bg-[#2A2C30] text-white';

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
      className="m-auto w-[min(92vw,31rem)] rounded-2xl border border-[#E5E4DF] bg-white p-0 text-[#111214] shadow-xl"
    >
      <div className="px-6 pt-5 pb-4 border-b border-[#E5E4DF] flex items-center justify-between gap-4">
        <h1 id={titleId} className="text-base font-semibold text-[#111214] tracking-tight">
          {title}
        </h1>
        <button
          type="button"
          onClick={onCancel}
          aria-label="关闭弹窗"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#8C9099] hover:text-[#111214] hover:bg-[#F6F6F3] transition-colors"
        >
          ✕
        </button>
      </div>
      <div className="px-6 py-5 text-sm text-[#5E626B] space-y-3 leading-relaxed">{children}</div>
      <div className="px-6 py-4 border-t border-[#E5E4DF] bg-[#FAF9F6] flex items-center justify-end gap-2">
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          className="px-4 py-2 rounded-lg text-sm text-[#5E626B] hover:text-[#111214] hover:bg-[#EFECE6] transition-colors"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 ${toneClass}`}
        >
          {busy ? '处理中...' : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
