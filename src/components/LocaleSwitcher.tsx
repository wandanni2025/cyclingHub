import { useEffect, useRef, useState } from 'react';
import { useI18n, type Locale } from '../i18n';
import { analytics } from '../services/analytics';

const LOCALE_OPTIONS: Array<{ value: Locale; label: string; short: string }> = [
  { value: 'zh', label: '简体中文', short: '中' },
  { value: 'en', label: 'English', short: 'EN' },
];

export function LocaleSwitcher({ compact = false }: { compact?: boolean }) {
  const { locale, setLocale } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const current = LOCALE_OPTIONS.find((o) => o.value === locale) || LOCALE_OPTIONS[0];

  const handleSelect = (next: Locale) => {
    setOpen(false);
    if (next === locale) return;
    analytics.track('locale_switch', { from: locale, to: next, surface: compact ? 'mobile' : 'desktop' });
    setLocale(next);
  };

  return (
    <div ref={rootRef} className="relative shrink-0 select-none">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={locale === 'en' ? 'Switch language' : '切换语言'}
        title={locale === 'en' ? 'Switch language' : '切换语言'}
        className={`flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
          open
            ? 'bg-[#F2F2EE] text-[#18181B]'
            : 'text-[#71717A] hover:text-[#18181B] hover:bg-[#F4F4F0]'
        }`}
      >
        <svg
          viewBox="0 0 16 16"
          className="w-3.5 h-3.5 shrink-0 opacity-75"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6" />
          <path d="M2.3 8h11.4" />
          <path d="M8 2c1.6 1.7 2.4 3.7 2.4 6S9.6 12.3 8 14c-1.6-1.7-2.4-3.7-2.4-6S6.4 3.7 8 2Z" />
        </svg>
        <span className="leading-none">{current.short}</span>
        <svg
          viewBox="0 0 12 12"
          className={`w-2.5 h-2.5 text-[#A1A1AA] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 4.5L6 7.5L9 4.5" />
        </svg>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={locale === 'en' ? 'Language' : '语言'}
          className="absolute right-0 mt-2 w-32 rounded-2xl bg-white shadow-xl border border-[#F0EFEA] p-1 z-50 text-xs"
        >
          {LOCALE_OPTIONS.map((opt) => {
            const active = opt.value === locale;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => handleSelect(opt.value)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#F7F7F5] text-[#18181B] font-semibold'
                    : 'text-[#52525B] hover:bg-[#F7F7F5] hover:text-[#18181B]'
                }`}
              >
                <span>{opt.label}</span>
                {active && (
                  <svg
                    viewBox="0 0 14 14"
                    className="w-3.5 h-3.5 text-[#D94E1F] shrink-0"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 7.3L5.6 10L11 4.2" />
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
