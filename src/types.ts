export interface WorkoutBlock {
  type: string;
  duration: number;
  powerLow?: number;
  powerHigh?: number;
  power?: number;
  cadence?: number;
  cadenceLow?: number;
  cadenceHigh?: number;
  repeat?: number; // number of times to repeat this block (default 1)
  groupId?: string; // blocks with same groupId form a repeat group
}

export interface Workout {
  id: string;
  name: string;
  description: string;
  category: string;
  source: string;
  sportType: string;
  tags: string[];
  author: string;
  duration_seconds: number;
  normalized_power_pct: number;
  blocks: WorkoutBlock[];
  raw_zwo_file: string;
  favoriteAt?: string | null; // ISO timestamp when favorited, null = not favorited
}

export type Zone = 'Z1' | 'Z2' | 'Z3' | 'Z4' | 'Z5' | 'Z6' | 'Z7';

export function getZone(powerPctFtp: number): Zone {
  if (powerPctFtp < 0.55) return 'Z1';
  if (powerPctFtp < 0.75) return 'Z2';
  if (powerPctFtp < 0.90) return 'Z3';
  if (powerPctFtp < 1.05) return 'Z4';
  if (powerPctFtp < 1.20) return 'Z5';
  if (powerPctFtp < 1.50) return 'Z6';
  return 'Z7';
}

export const ZONE_COLORS: Record<Zone, string> = {
  Z1: '#9CA3AF',
  Z2: '#3B82F6',
  Z3: '#22C55E',
  Z4: '#FACC15',
  Z5: '#EF4444',
  Z6: '#991B1B',
  Z7: '#A855F7',
};

export const ZONE_BG_CLASSES: Record<Zone, string> = {
  Z1: 'bg-gray-400',
  Z2: 'bg-blue-500',
  Z3: 'bg-green-500',
  Z4: 'bg-yellow-400',
  Z5: 'bg-red-500',
  Z6: 'bg-red-900',
  Z7: 'bg-purple-500',
};

export const ZONE_LABELS: Record<Zone, string> = {
  Z1: '恢复',
  Z2: '耐力',
  Z3: '节奏',
  Z4: '阈值',
  Z5: 'VO2max',
  Z6: '无氧',
  Z7: '神经肌肉',
};

export type IntensityLevel = 'easy' | 'medium' | 'hard';

export function getIntensityLevel(np: number): IntensityLevel {
  if (np < 0.55) return 'easy';
  if (np < 0.85) return 'medium';
  return 'hard';
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}秒`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h${m > 0 ? ` ${m}m` : ''}`;
  if (s > 0) return `${m}m${s}s`;
  return `${m}m`;
}

export function expandBlocks(blocks: WorkoutBlock[]): WorkoutBlock[] {
  const result: WorkoutBlock[] = [];
  let i = 0;
  while (i < blocks.length) {
    if (blocks[i].groupId) {
      // Group: find all consecutive blocks with same groupId, repeat them as a group
      const gid = blocks[i].groupId;
      const repeat = blocks[i].repeat && blocks[i].repeat! > 1 ? blocks[i].repeat! : 1;
      const groupBlocks: WorkoutBlock[] = [];
      while (i < blocks.length && blocks[i].groupId === gid) {
        const { repeat: _r, groupId: _g, ...rest } = blocks[i];
        groupBlocks.push(rest);
        i++;
      }
      for (let r = 0; r < repeat; r++) {
        result.push(...groupBlocks);
      }
    } else {
      // Single block: repeat individually
      const repeat = blocks[i].repeat && blocks[i].repeat! > 1 ? blocks[i].repeat! : 1;
      for (let r = 0; r < repeat; r++) {
        const { repeat: _r, groupId: _g, ...rest } = blocks[i];
        result.push(rest);
      }
      i++;
    }
  }
  return result;
}

export function getBlockPower(block: WorkoutBlock): number {
  if (block.power !== undefined) return block.power;
  if (block.powerLow !== undefined && block.powerHigh !== undefined) {
    return (block.powerLow + block.powerHigh) / 2;
  }
  return 0;
}
