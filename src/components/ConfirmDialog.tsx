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
 * Native <dialog> modal following Modern Web Guidance:
 * - Uses showModal() for native top-layer, inert background, Esc dismiss & focus return.
 * - No redundant role="dialog" / aria-modal.
 * - Includes pointer outside fallback for Safari where closedby="any" is unsupported.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel = '确认执行',
  cancelLabel = '取消',
  confirmTone = 'emerald',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Safari fallback for light-dismiss when closedBy is not natively supported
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
      ? 'bg-amber-500 hover:bg-amber-400 text-gray-950'
      : confirmTone === 'primary'
        ? 'bg-cyan-500 hover:bg-cyan-400 text-gray-950'
        : 'bg-emerald-500 hover:bg-emerald-400 text-gray-950';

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
      className="m-auto w-[min(92vw,32rem)] rounded-2xl border border-gray-700 bg-gray-900 p-0 text-gray-100 shadow-2xl"
    >
      <div className="px-6 pt-5 pb-4 border-b border-gray-800 flex items-center justify-between gap-4">
        <h1 id={titleId} className="text-lg font-bold text-white">
          {title}
        </h1>
        <button
          type="button"
          onClick={onCancel}
          aria-label="关闭弹窗"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-400 hover:text-white hover:bg-gray-800"
        >
          ✕
        </button>
      </div>
      <div className="px-6 py-4 text-sm text-gray-300 space-y-3">{children}</div>
      <div className="px-6 py-4 border-t border-gray-800 flex items-center justify-end gap-2">
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          className="px-4 py-2 rounded-lg text-sm text-gray-300 hover:text-white hover:bg-gray-800 transition-colors"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors disabled:opacity-50 ${toneClass}`}
        >
          {busy ? '处理中...' : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
