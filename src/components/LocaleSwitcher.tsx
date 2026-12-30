import { useI18n } from '../i18n';
import { analytics } from '../services/analytics';

export function LocaleSwitcher({ compact = false }: { compact?: boolean }) {
  const { locale, setLocale } = useI18n();

  const handleSelect = (next: 'zh' | 'en') => {
    if (next === locale) return;
    analytics.track('locale_switch', { from: locale, to: next, surface: compact ? 'mobile' : 'desktop' });
    setLocale(next);
  };

  return (
    <div
      role="group"
      aria-label={locale === 'en' ? 'Language selector' : '语言切换'}
      className="inline-flex items-center rounded-full bg-[#F2F2EE] p-0.5 text-[11px] font-medium shrink-0 select-none"
    >
      <button
        type="button"
        onClick={() => handleSelect('zh')}
        aria-pressed={locale === 'zh'}
        className={`px-2 py-0.5 rounded-full transition-colors cursor-pointer ${
          locale === 'zh'
            ? 'bg-white text-[#18181B] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
            : 'text-[#71717A] hover:text-[#18181B]'
        }`}
      >
        中
      </button>
      <button
        type="button"
        onClick={() => handleSelect('en')}
        aria-pressed={locale === 'en'}
        className={`px-2 py-0.5 rounded-full transition-colors cursor-pointer ${
          locale === 'en'
            ? 'bg-white text-[#18181B] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
            : 'text-[#71717A] hover:text-[#18181B]'
        }`}
      >
        EN
      </button>
    </div>
  );
}
