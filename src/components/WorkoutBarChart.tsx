import { useState, useCallback, memo, useMemo } from 'react';
import { Workout, Zone, getZone, ZONE_COLORS, getBlockPower, expandBlocks, previewBarsToBlocks } from '../types';

const EDITORIAL_ZONE_COLORS: Record<Zone, string> = {
  Z1: '#D8D7D1',
  Z2: '#B8BFC9',
  Z3: '#8A92A0',
  Z4: '#545B68',
  Z5: '#D94E1F',
  Z6: '#C44217',
  Z7: '#9E310E',
};

interface WorkoutBarChartProps {
  workout: Workout;
  compact?: boolean;
  /** 'editorial' renders a calm low-saturation slate silhouette (Z5+ peak accent only) for dense calendar grids */
  variant?: 'zone' | 'editorial';
  ftp?: number;
  showDuration?: boolean;
}

interface TooltipInfo {
  x: number;
  y: number;
  power: number;   // fraction of FTP
  blockMin: string;
}

export const WorkoutBarChart = memo(function WorkoutBarChart({
  workout,
  compact = false,
  variant = 'zone',
  ftp,
  showDuration = false,
}: WorkoutBarChartProps) {
  const [tooltip, setTooltip] = useState<TooltipInfo | null>(null);

  // Support both full blocks and lazy-indexed compact preview_bars
  const expandedBlocks = useMemo(() => {
    if (workout.blocks && workout.blocks.length > 0) {
      return expandBlocks(workout.blocks);
    }
    if (workout.preview_bars && workout.preview_bars.length > 0) {
      return previewBarsToBlocks(workout.preview_bars);
    }
    return [];
  }, [workout.blocks, workout.preview_bars]);

  const handleMouseMove = useCallback((
    e: React.MouseEvent<HTMLDivElement>,
    block: typeof workout.blocks[0],
    barHeight: number,
    isRamp: boolean,
    powerLow: number,
    powerHigh: number,
    _maxPower: number,
    _availableHeight: number,
    _topPadding: number,
    containerHeight: number
  ) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mouseY = e.clientY - rect.top; // relative to block div
    // The bar is positioned at the bottom. Bar occupies bottom barHeight px.
    // Mouse position within the bar from bottom: barHeight - (containerHeight - mouseY)
    const yFromBottom = barHeight - (containerHeight - mouseY);
    // Fraction of bar height (0 = bottom, 1 = top)
    const fraction = Math.max(0, Math.min(1, yFromBottom / barHeight));

    // For ramp blocks, interpolate between powerLow and powerHigh based on fraction
    // For flat blocks, power is constant
    let power: number;
    if (isRamp) {
      // fraction 0 = bottom = min(powerLow, powerHigh), fraction 1 = top = max(powerLow, powerHigh)
      const minP = Math.min(powerLow, powerHigh);
      const maxP = Math.max(powerLow, powerHigh);
      power = minP + fraction * (maxP - minP);
    } else {
      power = powerLow; // flat block, same power everywhere
    }

    setTooltip({
      x: e.clientX,
      y: e.clientY,
      power,
      blockMin: formatMin(block.duration),
    });
  }, []);

  const handleMouseLeave = useCallback(() => {
    setTooltip(null);
  }, []);

  // Compute total duration from expanded blocks to ensure consistency
  const totalDuration = expandedBlocks.reduce((sum, b) => sum + b.duration, 0);

  if (totalDuration <= 0 || expandedBlocks.length === 0) {
    return <div className="h-full bg-[#F2F1EC] rounded-lg" />;
  }

  // Find the max power across all blocks for relative height scaling
  const MIN_POWER = 0.01; // floor to avoid zero-height bars
  const maxPower = Math.max(...expandedBlocks.map(b => {
    const high = b.powerHigh ?? b.power ?? 0;
    const low = b.powerLow ?? b.power ?? 0;
    return Math.max(high, low, MIN_POWER);
  }));

  const isEditorial = variant === 'editorial';
  const palette = isEditorial ? EDITORIAL_ZONE_COLORS : ZONE_COLORS;
  const containerHeight = isEditorial ? 52 : compact ? 80 : 160;
  const topPadding = isEditorial ? 4 : 5;
  const availableHeight = containerHeight - topPadding;

  return (
    <>
      <div
        className={`flex w-full items-end rounded-lg overflow-hidden ${isEditorial ? 'bg-[#F3F2EE]' : 'bg-[#F2F1EC]'}`}
        style={{ height: `${containerHeight}px` }}
        title={compact ? `${workout.name} - ${formatMin(totalDuration)}` : undefined}
      >
      {expandedBlocks.map((block, i) => {
        const widthPct = (block.duration / totalDuration) * 100;
        if (widthPct < 0.1) return null;

        const isFreeRide = block.type === 'FreeRide';
        const powerLow = block.powerLow ?? block.power ?? 0;
        const powerHigh = block.powerHigh ?? block.power ?? 0;

        // For gradient blocks (ramp), show gradient
        const isRamp = Math.abs(powerHigh - powerLow) > 0.01;
        const avgPower = getBlockPower(block);
        const zone = getZone(avgPower);
        const color = isFreeRide ? (isEditorial ? '#A7ADB8' : '#4B5563') : palette[zone];

        // Calculate bar heights relative to max power
        const peakPower = Math.max(powerLow, powerHigh);
        const barHeight = maxPower > 0
          ? Math.max((peakPower / maxPower) * availableHeight + topPadding, topPadding + 4)
          : availableHeight + topPadding;

        // For ramp blocks, compute start/end heights and clip-path
        let rampStartHeight = 0;
        let rampEndHeight = 0;
        let clipPath: string | undefined;
        if (isRamp && maxPower > 0) {
          rampStartHeight = Math.max((powerLow / maxPower) * availableHeight + topPadding, topPadding + 4);
          rampEndHeight = Math.max((powerHigh / maxPower) * availableHeight + topPadding, topPadding + 4);
          const startPct = (rampStartHeight / barHeight) * 100;
          const endPct = (rampEndHeight / barHeight) * 100;
          clipPath = `polygon(0% ${100 - startPct}%, 100% ${100 - endPct}%, 100% 100%, 0% 100%)`;
        }

        const blockMin = formatMin(block.duration);
        const powerLabel = ftp
          ? `${Math.round(avgPower * 100)}% (${Math.round(avgPower * ftp)}W)`
          : `${Math.round(avgPower * 100)}%`;

        return (
          <div
            key={i}
            className="relative group"
            style={{ width: `${widthPct}%`, height: `${containerHeight}px` }}
            onMouseMove={!compact ? (e) => handleMouseMove(e, block, barHeight, isRamp, powerLow, powerHigh, maxPower, availableHeight, topPadding, containerHeight) : undefined}
            onMouseLeave={!compact ? handleMouseLeave : undefined}
          >
            {/* The actual colored bar */}
            <div
              className={`absolute bottom-0 left-0 right-0 ${isRamp ? '' : 'rounded-t-sm'}`}
              style={{
                height: `${barHeight}px`,
                backgroundColor: color,
                ...(isRamp
                  ? {
                      background: isFreeRide
                        ? `linear-gradient(to right, #9CA3AF, #6B7280)`
                        : `linear-gradient(to right, ${palette[getZone(powerLow)]}, ${palette[getZone(powerHigh)]})`,
                      clipPath,
                    }
                  : {}),
              }}
            >
              {/* Duration label inside bar (only for larger blocks in detail view) */}
              {!compact && showDuration && widthPct > 8 && barHeight > 20 && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="text-[10px] text-white/80 font-medium">{blockMin}</span>
                </div>
              )}
            </div>

            {/* Original CSS tooltip for compact mode only */}
            {compact && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-2.5 py-1 bg-[#111214] text-white text-xs rounded-md whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-50 shadow-md">
                <div>{isFreeRide ? 'FreeRide · ' : ''}{blockMin} · {powerLabel}</div>
                {isRamp && (
                  <div>
                    {Math.round(powerLow * 100)}% → {Math.round(powerHigh * 100)}%
                    {ftp && ` (${Math.round(powerLow * ftp)}W → ${Math.round(powerHigh * ftp)}W)`}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      </div>

      {/* Floating tooltip that follows the mouse cursor */}
      {!compact && tooltip && (
        <div
          className="fixed pointer-events-none z-[9999] px-2.5 py-1.5 bg-[#111214] text-white text-xs rounded-md shadow-lg whitespace-nowrap"
          style={{
            left: `${Math.min(tooltip.x + 12, window.innerWidth - 160)}px`,
            top: `${Math.max(tooltip.y - 48, 4)}px`,
          }}
        >
          <div className="font-medium num-tabular">
            {Math.round(tooltip.power * 100)}% FTP
            {ftp && ` · ${Math.round(tooltip.power * ftp)}W`}
          </div>
          <div className="text-gray-300">{tooltip.blockMin}</div>
        </div>
      )}
    </>
  );
});

function formatMin(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s}s`;
  if (s === 0) return `${m}m`;
  return `${m}m${s}s`;
}

/* Zone distribution stats */
export function ZoneDistribution({ workout }: { workout: Workout; ftp?: number }) {
  const dist = computeZoneDistribution(workout);
  const total = Object.values(dist).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5E626B]">Zone 分布</h4>
      <div className="space-y-1.5">
        {(Object.entries(dist) as [Zone, number][])
          .filter(([, v]) => v > 0)
          .sort(([, a], [, b]) => b - a)
          .map(([zone, seconds]) => {
            const pct = total > 0 ? (seconds / total) * 100 : 0;
            const label = zone === 'Z1' ? 'Z1 恢复' : zone === 'Z2' ? 'Z2 耐力' : zone === 'Z3' ? 'Z3 节奏' : zone === 'Z4' ? 'Z4 阈值' : zone === 'Z5' ? 'Z5 VO2max' : zone === 'Z6' ? 'Z6 无氧' : 'Z7 神经肌肉';
            return (
              <div key={zone} className="flex items-center gap-2.5 text-xs">
                <div className="w-16 text-[#5E626B] font-medium">{label}</div>
                <div className="flex-1 h-2.5 bg-[#F1F0EB] rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${pct}%`, backgroundColor: ZONE_COLORS[zone] }}
                  />
                </div>
                <div className="w-20 text-right text-[#5E626B] num-tabular">
                  {formatMin(seconds)} ({pct.toFixed(0)}%)
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
}

function computeZoneDistribution(workout: Workout): Record<Zone, number> {
  const dist: Record<Zone, number> = { Z1: 0, Z2: 0, Z3: 0, Z4: 0, Z5: 0, Z6: 0, Z7: 0 };
  for (const block of expandBlocks(workout.blocks)) {
    if (block.type === 'FreeRide') continue; // freeride 不计入 zone 分布
    const avgPower = getBlockPower(block);
    const zone = getZone(avgPower);
    dist[zone] += block.duration;
  }
  return dist;
}
