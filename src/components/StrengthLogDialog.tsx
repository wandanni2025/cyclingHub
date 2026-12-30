import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { analytics } from '../services/analytics';
import type { StrengthActivityRecord } from '../types';

interface StrengthLogDialogProps {
  open: boolean;
  initialDate: string;
  weightKg: number;
  raceDate?: string;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    date: string;
    focus: StrengthActivityRecord['focus'];
    durationMin: number;
    feel: 'easy' | 'normal' | 'sore';
  }) => Promise<void> | void;
}

const FOCUS_OPTIONS: Array<{
  id: StrengthActivityRecord['focus'];
  labelZh: string;
  labelEn: string;
  subZh: string;
  subEn: string;
  defaultMin: number;
}> = [
  {
    id: 'lower_body',
    labelZh: '下肢力量',
    labelEn: 'Lower Body',
    subZh: '深蹲 / 硬拉 / 单腿',
    subEn: 'Squat / Deadlift',
    defaultMin: 35,
  },
  {
    id: 'full_body',
    labelZh: '全身综合',
    labelEn: 'Full Body',
    subZh: '下肢 + 核心上肢',
    subEn: 'Legs + Core/Upper',
    defaultMin: 45,
  },
  {
    id: 'upper_core',
    labelZh: '核心 / 上肢',
    labelEn: 'Core / Upper',
    subZh: '平板 / 划船（不累腿）',
    subEn: 'Plank / Row (leg-safe)',
    defaultMin: 25,
  },
];

const DURATION_OPTIONS = [20, 35, 45, 60] as const;

const FEEL_OPTIONS: Array<{
  id: 'easy' | 'normal' | 'sore';
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'easy', labelZh: '轻松激活', labelEn: 'Easy activation' },
  { id: 'normal', labelZh: '正常训练', labelEn: 'Solid session' },
  { id: 'sore', labelZh: '腿酸力竭', labelEn: 'Heavy / sore' },
];

function diffDays(laterYmd: string, earlierYmd: string): number {
  const a = Date.parse(`${laterYmd.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${earlierYmd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.round((a - b) / 86_400_000);
}

export function StrengthLogDialog({
  open,
  initialDate,
  weightKg,
  raceDate,
  busy = false,
  onClose,
  onSubmit,
}: StrengthLogDialogProps) {
  const { isEn, pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [date, setDate] = useState(initialDate);
  const [focus, setFocus] = useState<StrengthActivityRecord['focus']>('lower_body');
  const [durationMin, setDurationMin] = useState<number>(35);
  const [feel, setFeel] = useState<'easy' | 'normal' | 'sore'>('normal');
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    setDate(initialDate);
  }, [initialDate, open]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  if (!open) {
    return <dialog ref={dialogRef} className="hidden" />;
  }

  const safeW = Math.max(40, Math.min(120, weightKg || 65));
  const bonusKcal = focus === 'upper_core' ? 100 : 200;
  const bonusProteinG = focus === 'upper_core' ? Math.round(safeW * 0.1) : Math.round(safeW * 0.2);

  const daysToRace = raceDate ? diffDays(raceDate, date) : 999;
  const showPreRaceEccentricWarn =
    focus !== 'upper_core' && daysToRace >= 0 && daysToRace <= 10;

  const handleFocusPick = (opt: (typeof FOCUS_OPTIONS)[number]) => {
    analytics.track('strength_focus_select', { focus: opt.id });
    setFocus(opt.id);
    setDurationMin(opt.defaultMin);
  };

  const handleSave = async () => {
    if (busy) return;
    await onSubmit({ date, focus, durationMin, feel });
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="m-auto w-[min(92vw,440px)] rounded-[22px] bg-white p-0 text-[#18181B] shadow-[0_24px_60px_rgba(0,0,0,0.14)] backdrop:bg-black/30 backdrop:backdrop-blur-[2px]"
    >
      <div className="p-6 space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#18181B] tracking-tight">
              {pick('记一节力量训练', 'Log Strength Session')}
            </h2>
            <p className="text-[11px] text-[#8A8A93] mt-0.5">
              {pick('3 秒打卡 · 自动联动营养蛋白加成与次日排酸提醒', '3-sec log · auto-syncs protein target & DOMS guard')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={pick('关闭', 'Close')}
            className="w-7 h-7 rounded-lg hover:bg-[#F5F5F2] text-[#71717A] hover:text-[#18181B] text-base leading-none"
          >
            ×
          </button>
        </div>

        {/* Date Row */}
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#F7F7F5] text-xs">
          <span className="text-[#71717A]">{pick('训练日期', 'Date')}</span>
          <input
            type="date"
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className="bg-transparent font-medium text-[#18181B] num-tabular focus:outline-none"
          />
        </div>

        {/* Step 1: Focus (3 crisp cards) */}
        <div className="space-y-2">
          <div className="text-[11px] font-medium text-[#71717A]">
            {pick('1. 练了什么部位', '1. Focus')}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {FOCUS_OPTIONS.map((opt) => {
              const active = focus === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleFocusPick(opt)}
                  className={`text-left px-3 py-2.5 rounded-xl transition-colors ${
                    active
                      ? 'bg-[#18181B] text-white'
                      : 'bg-[#F7F7F5] hover:bg-[#EFEFED] text-[#18181B]'
                  }`}
                >
                  <div className="text-xs font-semibold">
                    {isEn ? opt.labelEn : opt.labelZh}
                  </div>
                  <div
                    className={`text-[10.5px] mt-0.5 leading-snug ${
                      active ? 'text-white/75' : 'text-[#8A8A93]'
                    }`}
                  >
                    {isEn ? opt.subEn : opt.subZh}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Step 2: Duration & Feel */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-[#71717A]">
              {pick('2. 时长', '2. Duration')}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {DURATION_OPTIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    analytics.track('strength_duration_select', { durationMin: m });
                    setDurationMin(m);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-xs num-tabular transition-colors ${
                    durationMin === m ? 'chip-selected' : 'chip-selectable'
                  }`}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-medium text-[#71717A]">
              {pick('3. 体感（可选）', '3. Feel (optional)')}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {FEEL_OPTIONS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    analytics.track('strength_feel_select', { feel: f.id });
                    setFeel(f.id);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                    feel === f.id ? 'chip-selected' : 'chip-selectable'
                  }`}
                >
                  {isEn ? f.labelEn : f.labelZh}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Automatic P0 Pre-Race Eccentric Warning */}
        {showPreRaceEccentricWarn && (
          <div className="rounded-xl bg-[#FFF6F2] px-3.5 py-2.5 text-[11.5px] text-[#C2410C] leading-relaxed">
            {isEn
              ? `Heads-up: ${daysToRace}d before your target race — avoid heavy eccentric single-leg work (Bulgarian split squats) so DOMS won't dull race watts.`
              : `赛前红线提醒：距目标赛日仅剩 ${daysToRace} 天，下肢请避开保加利亚分腿蹲等大重量单腿强离心，防 3–5 天 DOMS 拖累比赛瓦数。`}
          </div>
        )}

        {/* Collapsible Cyclist 30m Anti-Bodybuilding Cheat Sheet */}
        <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 text-xs">
          <button
            type="button"
            onClick={() => {
              analytics.track('strength_guide_toggle', { open: !showGuide });
              setShowGuide((v) => !v);
            }}
            className="w-full flex items-center justify-between text-[#52525B] hover:text-[#18181B] font-medium"
          >
            <span>{pick('骑友 30m 高效力量参考动作（大重量低次数 · 不增废重）', '30m Cyclist Strength Template (Heavy, Low-Rep)')}</span>
            <span className="text-[#A1A1AA]">{showGuide ? '−' : '+'}</span>
          </button>
          {showGuide && (
            <ul className="mt-2.5 pt-2.5 border-t border-[#EAEAE4] space-y-1.5 text-[11.5px] text-[#52525B] leading-relaxed">
              <li>
                <strong className="text-[#18181B]">{pick('热身 5m：', 'Warm-up 5m: ')}</strong>
                {pick('臀桥 × 12 + 自重深蹲 × 10 + 髋关节绕环', 'Glute bridges × 12 + bodyweight squats × 10')}
              </li>
              <li>
                <strong className="text-[#18181B]">{pick('主项 1（最大力量）：', 'Main 1 (Max Strength): ')}</strong>
                {pick('杠铃深蹲 / 陷阱杠硬拉 3×5 @ RPE 8（留 1–2 次余力不力竭，组间休 2–3m）', 'Back squat / Trap-bar deadlift 3×5 @ RPE 8 (1–2 RIR, 2–3m rest)')}
              </li>
              <li>
                <strong className="text-[#18181B]">{pick('主项 2（单腿稳定）：', 'Main 2 (Single-Leg): ')}</strong>
                {pick('保加利亚分腿蹲或单腿硬拉 3×6/侧（赛/测前 10 天跳过此项）', 'Split squat or single-leg RDL 3×6/side (skip within 10d of race/FTP test)')}
              </li>
              <li>
                <strong className="text-[#18181B]">{pick('核心收尾 5m：', 'Core 5m: ')}</strong>
                {pick('侧桥 + 死虫式各 2 组 × 40s，稳住爬坡摇车骨盆不晃', 'Side plank + dead bug 2×40s each for climbing pelvis stability')}
              </li>
            </ul>
          )}
        </div>

        {/* Footer with transparent linkage preview */}
        <div className="flex items-center justify-between gap-3 pt-1">
          <div className="text-[11px] text-[#71717A] num-tabular">
            {isEn
              ? `Auto nutrition boost: +${bonusKcal} kcal · +${bonusProteinG}g P`
              : `保存后当天营养自动 +${bonusKcal} kcal · 蛋白 +${bonusProteinG}g`}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleSave}
            className="btn-primary h-9 px-5 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-50"
          >
            {busy ? pick('保存中…', 'Saving…') : pick('保存打卡', 'Save')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
