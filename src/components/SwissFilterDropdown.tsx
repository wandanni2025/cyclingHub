import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n';

export interface SwissFilterOption<T extends string> {
  value: T;
  label: string;
  shortLabel?: string;
}

interface SwissFilterDropdownProps<T extends string> {
  label: string;
  value: T;
  defaultValue?: T;
  options: ReadonlyArray<SwissFilterOption<T>>;
  onChange: (next: T) => void;
  align?: 'left' | 'right';
}

/**
 * Quiet Swiss Editorial custom dropdown pill + floating white listbox menu.
 * Replaces jarring native OS <select> dark-gray popup menus on compact 3–5 option filter bars.
 */
export function SwissFilterDropdown<T extends string>({
  label,
  value,
  defaultValue,
  options,
  onChange,
  align = 'left',
}: SwissFilterDropdownProps<T>) {
  const { pick } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = useId();

  const selectedIdx = Math.max(
    0,
    options.findIndex((o) => o.value === value)
  );
  const selected = options[selectedIdx] || options[0];
  const isFiltered = defaultValue !== undefined && value !== defaultValue;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const focusOptionAt = (idx: number) => {
    const clamped = ((idx % options.length) + options.length) % options.length;
    optionRefs.current[clamped]?.focus();
  };

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={pick(`对标${label}：${selected?.label || ''}`, `${label}: ${selected?.label || ''}`)}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            requestAnimationFrame(() => focusOptionAt(selectedIdx));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
            requestAnimationFrame(() => focusOptionAt(selectedIdx));
          }
        }}
        className={`h-9 px-3.5 rounded-[10px] bg-white hover:bg-[#FCFCFA] text-xs inline-flex items-center gap-2 transition-all cursor-pointer select-none touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D94E1F] ${
          open
            ? 'ring-1 ring-[#18181B]/18 shadow-[0_2px_8px_rgba(17,18,20,0.06)]'
            : 'shadow-[0_1px_2px_rgba(17,18,20,0.03)]'
        }`}
      >
        {isFiltered ? (
          <>
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" aria-hidden="true" />
            <span className="font-semibold text-[#18181B] whitespace-nowrap">
              {selected?.label}
            </span>
          </>
        ) : (
          <>
            <span className="text-[#A1A1AA] whitespace-nowrap">{label}</span>
            <span className="font-medium text-[#18181B] whitespace-nowrap">
              {selected?.shortLabel || selected?.label}
            </span>
          </>
        )}
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className={`w-3.5 h-3.5 text-[#71717A] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-[#18181B]' : ''
          }`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4.25 6.25L8 10L11.75 6.25" />
        </svg>
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={pick(`选择对标${label}`, `Select ${label}`)}
          className={`view-enter absolute top-[calc(100%+6px)] ${
            align === 'right' ? 'right-0' : 'left-0'
          } z-50 min-w-[144px] rounded-[14px] bg-white p-1.5 border border-[#EFEFED] shadow-[0_14px_34px_rgba(17,18,20,0.10),0_1px_3px_rgba(17,18,20,0.05)]`}
        >
          {options.map((opt, idx) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    focusOptionAt(idx + 1);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    focusOptionAt(idx - 1);
                  } else if (e.key === 'Home') {
                    e.preventDefault();
                    focusOptionAt(0);
                  } else if (e.key === 'End') {
                    e.preventDefault();
                    focusOptionAt(options.length - 1);
                  }
                }}
                className={`w-full px-3 py-2 rounded-[9px] text-xs flex items-center justify-between gap-3 transition-colors text-left focus:outline-none focus-visible:bg-[#F4F4F0] ${
                  active
                    ? 'bg-[#F7F7F5] text-[#18181B] font-semibold'
                    : 'text-[#52525B] hover:bg-[#F7F7F5]/75 hover:text-[#18181B]'
                }`}
              >
                <span className="whitespace-nowrap">{opt.label}</span>
                {active && (
                  <svg
                    viewBox="0 0 16 16"
                    aria-hidden="true"
                    className="w-3.5 h-3.5 text-[#D94E1F] shrink-0"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M3.5 8.5L6.5 11.5L12.5 4.8" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
