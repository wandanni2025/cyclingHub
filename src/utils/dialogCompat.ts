import { useEffect, type RefObject } from 'react';

export function isDialogOpenCompat(el: HTMLDialogElement | null): boolean {
  return Boolean(el && (el.open || el.hasAttribute('open')));
}

export function safeShowModal(el: HTMLDialogElement | null): void {
  if (!el) return;
  if (typeof el.showModal === 'function') {
    try {
      if (!el.open) el.showModal();
      return;
    } catch {
      // Fallback below for legacy WebViews (e.g. WeChat / iOS < 15.4)
    }
  }
  el.setAttribute('open', '');
  el.classList.add('dialog-compat-fallback');
}

export function safeCloseDialog(el: HTMLDialogElement | null): void {
  if (!el) return;
  if (typeof el.close === 'function' && el.open) {
    try {
      el.close();
    } catch {
      // Ignore native close errors and ensure attribute cleanup below
    }
  }
  el.removeAttribute('open');
  el.classList.remove('dialog-compat-fallback');
}

export function safeRandomUUID(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fallback below
  }

  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    // Fallback below
  }

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Date.now() + Math.random() * 16) % 16 | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Fallback backdrop click dismissal when a dialog runs under `.dialog-compat-fallback`
 * (where box-shadow draws the overlay and native `::backdrop` / `closedBy` do not exist).
 */
export function useDialogCompatOutsideDismiss(
  ref: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onDismiss: () => void
): void {
  useEffect(() => {
    if (!open) return;
    const dialog = ref.current;
    if (!dialog || !dialog.classList.contains('dialog-compat-fallback')) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      if (!isDialogOpenCompat(dialog)) return;
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isDialogOpenCompat(dialog) && isOutside(e)) {
        onDismiss();
      }
      pressedOutside = false;
    };

    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
    };
  }, [ref, open, onDismiss]);
}
