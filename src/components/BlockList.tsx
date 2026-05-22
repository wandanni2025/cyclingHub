import { Workout, WorkoutBlock, getBlockPower, formatDuration, getZone, ZONE_COLORS, expandBlocks } from '../types';

interface BlockListProps {
  workout: Workout;
  ftp: number;
}

export function BlockList({ workout, ftp }: BlockListProps) {
  // Expand blocks to handle any groupId/repeat metadata (safety for legacy data)
  const displayBlocks = expandBlocks(workout.blocks).filter(b => b.type !== 'FreeRide');

  // Build segments: single blocks or repeat groups
  type Segment = { type: 'single'; block: WorkoutBlock; displayIndex: number } | { type: 'group'; blocks: WorkoutBlock[]; repeat: number; displayIndex: number };
  const segments: Segment[] = [];
  let idx = 1;
  let i = 0;
  while (i < displayBlocks.length) {
    // Check if this block belongs to a group (has groupId)
    if (displayBlocks[i].groupId) {
      const gid = displayBlocks[i].groupId;
      const repeat = displayBlocks[i].repeat && displayBlocks[i].repeat! > 1 ? displayBlocks[i].repeat! : 1;
      const groupBlocks: WorkoutBlock[] = [];
      while (i < displayBlocks.length && displayBlocks[i].groupId === gid) {
        const { repeat: _r, groupId: _g, ...rest } = displayBlocks[i];
        groupBlocks.push(rest);
        i++;
      }
      segments.push({ type: 'group', blocks: groupBlocks, repeat, displayIndex: idx });
      idx++;
    } else if (displayBlocks[i].repeat && displayBlocks[i].repeat! > 1) {
      // Single block with repeat > 1
      const repeat = displayBlocks[i].repeat!;
      const { repeat: _r, groupId: _g, ...rest } = displayBlocks[i];
      segments.push({ type: 'group', blocks: [rest], repeat, displayIndex: idx });
      i++;
      idx++;
    } else {
      segments.push({ type: 'single', block: displayBlocks[i], displayIndex: idx });
      i++;
      idx++;
    }
  }

  return (
    <div className="space-y-1">
      <h4 className="text-sm font-semibold text-gray-300 mb-2">训练段详情</h4>
      <div className="max-h-64 overflow-y-auto pr-1 space-y-1">
        {segments.map((seg, si) => {
          if (seg.type === 'single') {
            return <BlockRow key={si} block={seg.block} ftp={ftp} index={seg.displayIndex} />;
          } else {
            const { blocks: groupBlocks, repeat, displayIndex } = seg;
            const totalGroupDuration = groupBlocks.reduce((s, b) => s + b.duration, 0) * repeat;
            return (
              <div key={si} className="border border-purple-500/30 rounded overflow-hidden">
                <div className="flex items-center gap-2 px-2 py-1 bg-purple-900/20 text-xs text-purple-300">
                  <span className="font-medium">重复 {displayIndex}</span>
                  <span className="text-gray-400">{groupBlocks.length} 段 x {repeat} 次</span>
                  <span className="text-gray-500 ml-auto">{formatDuration(totalGroupDuration)}</span>
                </div>
                {groupBlocks.map((block, bi) => (
                  <BlockRow key={bi} block={block} ftp={ftp} index={0} subIndex={`${displayIndex}.${bi + 1}`} />
                ))}
              </div>
            );
          }
        })}
      </div>
    </div>
  );
}

function BlockRow({ block, ftp, index, subIndex }: { block: WorkoutBlock; ftp: number; index: number; subIndex?: string }) {
  const avgPower = getBlockPower(block);
  const zone = getZone(avgPower);
  const color = ZONE_COLORS[zone];
  const pctFtp = Math.round(avgPower * 100);
  const watts = Math.round(avgPower * ftp);
  const duration = formatDuration(block.duration);

  const powerLow = block.powerLow ?? block.power ?? 0;
  const powerHigh = block.powerHigh ?? block.power ?? 0;
  const isRamp = Math.abs(powerHigh - powerLow) > 0.01;

  return (
    <div className="flex items-center gap-2 px-2 py-1.5 bg-gray-800/50 rounded text-xs">
      <div className="w-2 h-6 rounded-sm shrink-0" style={{ backgroundColor: color }} />
      <div className="w-8 text-gray-500 font-mono">{subIndex || index}</div>
      <div className="w-16 text-gray-300">{duration}</div>
      <div className="flex-1">
        <span className="text-white font-medium">{pctFtp}% FTP</span>
        <span className="text-gray-400 ml-2">({watts}W)</span>
        {isRamp && (
          <span className="text-gray-500 ml-2">
            ({Math.round(powerLow * 100)}%→{Math.round(powerHigh * 100)}%)
          </span>
        )}
      </div>
      {(block.cadence || block.cadenceLow) && (
        <div className="text-gray-500">
          踏频 {block.cadence ?? `${block.cadenceLow}-${block.cadenceHigh}`} rpm
        </div>
      )}
    </div>
  );
}