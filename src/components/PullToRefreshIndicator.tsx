import { useI18n } from '../i18n';
import type { PullToRefreshPhase } from '../hooks/usePullToRefresh';

interface PullToRefreshIndicatorProps {
  phase: PullToRefreshPhase;
  pullDistance: number;
  progress: number;
  isDragging: boolean;
}

const RING_RADIUS = 7.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function PullToRefreshIndicator({
  phase,
  pullDistance,
  progress,
  isDragging,
}: PullToRefreshIndicatorProps) {
  const { pick } = useI18n();
  const visible = phase !== 'idle' || pullDistance > 0;
  const dashOffset = RING_CIRCUMFERENCE * (1 - Math.max(0.08, progress));

  const label =
    phase === 'ready'
      ? pick('松开刷新', 'Release to refresh')
      : phase === 'refreshing'
        ? pick('刷新中…', 'Refreshing…')
        : phase === 'updating'
          ? pick('发现新版本，更新中…', 'Updating to latest…')
          : phase === 'done'
            ? pick('已更新', 'Updated')
            : phase === 'offline'
              ? pick('网络离线', 'Offline')
              : pick('下拉刷新', 'Pull to refresh');

  return (
    <div
      aria-live="polite"
      aria-hidden={!visible || undefined}
      data-ptr-phase={phase}
      style={{
        height: `${Math.max(0, Math.round(pullDistance))}px`,
      }}
      className={`overflow-hidden pointer-events-none select-none bg-[#F7F7F5] ${
        isDragging ? '' : 'ptr-collapse-transition'
      }`}
    >
      <div
        className="h-full min-h-[40px] flex items-center justify-center gap-2 px-4 text-xs font-medium"
        style={{
          opacity: phase === 'idle' ? 0 : Math.min(1, Math.max(0.25, progress * 1.15)),
        }}
      >
        {phase === 'refreshing' || phase === 'updating' ? (
          <span
            aria-hidden="true"
            className="inline-block w-4 h-4 rounded-full border-2 border-[#E2E2DC] border-t-[#D94E1F] animate-spin shrink-0"
          />
        ) : phase === 'done' ? (
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
            className="text-[#16A34A] shrink-0"
          >
            <path
              d="M3.5 8.2L6.6 11.3L12.5 5.2"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : phase === 'offline' ? (
          <span aria-hidden="true" className="w-2 h-2 rounded-full bg-[#A1A1AA] shrink-0" />
        ) : (
          <svg
            width="18"
            height="18"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <circle
              cx="10"
              cy="10"
              r={RING_RADIUS}
              stroke="#E2E2DC"
              strokeWidth="1.8"
            />
            <circle
              cx="10"
              cy="10"
              r={RING_RADIUS}
              stroke={phase === 'ready' ? '#D94E1F' : '#52525B'}
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 10 10)"
            />
          </svg>
        )}
        <span
          className={
            phase === 'ready' || phase === 'updating'
              ? 'text-[#D94E1F]'
              : phase === 'done'
                ? 'text-[#18181B]'
                : 'text-[#71717A]'
          }
        >
          {label}
        </span>
      </div>
    </div>
  );
}
