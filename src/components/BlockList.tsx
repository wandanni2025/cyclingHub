import { Workout, WorkoutBlock, getBlockPower, formatDuration, getZone, ZONE_COLORS, expandBlocks } from '../types';
import { useI18n } from '../i18n';

interface BlockListProps {
  workout: Workout;
  ftp: number;
}

export function BlockList({ workout, ftp }: BlockListProps) {
  const { locale, pick } = useI18n();
  const displayBlocks = expandBlocks(workout.blocks).filter((b) => b.type !== 'FreeRide');

  type Segment =
    | { type: 'single'; block: WorkoutBlock; displayIndex: number }
    | { type: 'group'; blocks: WorkoutBlock[]; repeat: number; displayIndex: number };
  const segments: Segment[] = [];
  let idx = 1;
  let i = 0;
  while (i < displayBlocks.length) {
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
    <div className="space-y-1.5">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5E626B] mb-2">
        {pick('训练段详情', 'Block Breakdown')}
      </h4>
      <div className="max-h-64 overflow-y-auto pr-1 space-y-1">
        {segments.map((seg, si) => {
          if (seg.type === 'single') {
            return <BlockRow key={si} block={seg.block} ftp={ftp} index={seg.displayIndex} />;
          } else {
            const { blocks: groupBlocks, repeat, displayIndex } = seg;
            const totalGroupDuration = groupBlocks.reduce((s, b) => s + b.duration, 0) * repeat;
            return (
              <div key={si} className="rounded-xl overflow-hidden bg-[#F7F7F5]">
                <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-[#71717A] border-b border-[#EFEFED]">
                  <span className="font-semibold text-[#18181B]">
                    {pick(`重复组 ${displayIndex}`, `Repeat Group ${displayIndex}`)}
                  </span>
                  <span>
                    {pick(
                      `${groupBlocks.length} 段 × ${repeat} 次`,
                      `${groupBlocks.length} ${groupBlocks.length === 1 ? 'block' : 'blocks'} × ${repeat} reps`
                    )}
                  </span>
                  <span className="text-[#A1A1AA] ml-auto num-tabular">{formatDuration(totalGroupDuration, locale)}</span>
                </div>
                <div className="divide-y divide-[#EFEFED]">
                  {groupBlocks.map((block, bi) => (
                    <BlockRow key={bi} block={block} ftp={ftp} index={0} subIndex={`${displayIndex}.${bi + 1}`} />
                  ))}
                </div>
              </div>
            );
          }
        })}
      </div>
    </div>
  );
}

function BlockRow({
  block,
  ftp,
  index,
  subIndex,
}: {
  block: WorkoutBlock;
  ftp: number;
  index: number;
  subIndex?: string;
}) {
  const { locale } = useI18n();
  const avgPower = getBlockPower(block);
  const zone = getZone(avgPower);
  const color = ZONE_COLORS[zone];
  const pctFtp = Math.round(avgPower * 100);
  const watts = Math.round(avgPower * ftp);
  const duration = formatDuration(block.duration, locale);

  const powerLow = block.powerLow ?? block.power ?? 0;
  const powerHigh = block.powerHigh ?? block.power ?? 0;
  const isRamp = Math.abs(powerHigh - powerLow) > 0.01;

  return (
    <div className="flex items-center gap-2.5 px-2.5 py-1.5 bg-[#FAF9F6] rounded-lg text-xs">
      <div className="w-1.5 h-5 rounded-full shrink-0" style={{ backgroundColor: color }} />
      <div className="w-8 text-[#8C9099] num-tabular">{subIndex || index}</div>
      <div className="w-16 text-[#111214] font-medium num-tabular">{duration}</div>
      <div className="flex-1 min-w-0 num-tabular">
        <div>
          <span className="text-[#111214] font-semibold">{pctFtp}% FTP</span>
          <span className="text-[#5E626B] ml-2">{watts}W</span>
          {isRamp && (
            <span className="text-[#8C9099] ml-2">
              ({Math.round(powerLow * 100)}% → {Math.round(powerHigh * 100)}%)
            </span>
          )}
        </div>
        {block.text && (
          <div className="text-[11px] text-[#71717A] truncate mt-0.5">{block.text}</div>
        )}
      </div>
      {(block.cadence || block.cadenceLow) && (
        <div className="text-[#8C9099] num-tabular">
          {block.cadence ?? `${block.cadenceLow}–${block.cadenceHigh}`} rpm
        </div>
      )}
    </div>
  );
}
