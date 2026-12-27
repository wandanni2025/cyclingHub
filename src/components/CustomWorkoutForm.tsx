import React, { useState, useMemo } from 'react';
import { Workout, WorkoutBlock, formatDuration, getZone, ZONE_COLORS, expandBlocks } from '../types';
import { WorkoutBarChart } from './WorkoutBarChart';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

interface BlockInput {
  type: string;
  duration: number | ''; // seconds
  powerLow: number | ''; // percentage of FTP (e.g. 70 = 70% FTP)
  powerHigh: number | ''; // percentage of FTP (e.g. 70 = 70% FTP)
  cadence: number | '';
  repeat: number | ''; // how many times to repeat this block (1 = no repeat)
  groupId: string; // blocks with same groupId form a repeat group
}

const EMPTY_BLOCK: BlockInput = {
  type: 'SteadyState',
  duration: '',
  powerLow: '',
  powerHigh: '',
  cadence: '',
  repeat: '',
  groupId: '',
};

interface CustomWorkoutFormProps {
  onSave: (workout: Workout) => void;
  onCancel: () => void;
  initialWorkout?: Workout | null;
}

export function CustomWorkoutForm({ onSave, onCancel, initialWorkout }: CustomWorkoutFormProps) {
  // Convert WorkoutBlock[] to BlockInput[] for pre-filling
  const workoutToBlockInputs = (workout: Workout): { name: string; description: string; blocks: BlockInput[] } => {
    const inputs: BlockInput[] = workout.blocks.map(b => {
      let powerLow: number | '' = '';
      let powerHigh: number | '' = '';
      if (b.power !== undefined) {
        powerLow = Math.round(b.power * 100);
        powerHigh = '';
      } else if (b.powerLow !== undefined) {
        powerLow = Math.round(b.powerLow * 100);
        if (b.powerHigh !== undefined && Math.abs(b.powerHigh - b.powerLow) > 0.01) {
          powerHigh = Math.round(b.powerHigh * 100);
        } else {
          powerHigh = '';
        }
      }
      return {
        type: b.type || 'SteadyState',
        duration: b.duration || '',
        powerLow,
        powerHigh,
        cadence: b.cadence || '',
        repeat: b.repeat && b.repeat > 1 ? b.repeat : '',
        groupId: b.groupId || '',
      };
    });
    return {
      name: workout.name,
      description: workout.description || '',
      blocks: inputs.length > 0 ? inputs : [{ ...EMPTY_BLOCK }],
    };
  };

  const initialData = initialWorkout ? workoutToBlockInputs(initialWorkout) : null;
  const [name, setName] = useState(initialData?.name || '');
  const [description, setDescription] = useState(initialData?.description || '');
  const [blocks, setBlocks] = useState<BlockInput[]>(initialData?.blocks || [{ ...EMPTY_BLOCK }]);
  const [groupingState, setGroupingState] = useState<{ active: boolean; selectedIndices: number[] }>({ active: false, selectedIndices: [] });

  // Convert input blocks to WorkoutBlock[], keeping groupId for proper expansion
  const workoutBlocks: WorkoutBlock[] = useMemo(() => {
    return blocks.map(b => {
      const pLow = b.powerLow === '' ? 0 : b.powerLow / 100;
      const pHigh = b.powerHigh === '' ? pLow : b.powerHigh / 100;
      const isRamp = Math.abs(pHigh - pLow) > 0.01;
      const block: WorkoutBlock = {
        type: b.type,
        duration: b.duration === '' ? 0 : b.duration,
      };
      if (isRamp) {
        block.powerLow = pLow;
        block.powerHigh = pHigh;
      } else {
        block.power = pLow;
      }
      const cadenceVal = b.cadence === '' ? 0 : b.cadence;
      if (cadenceVal > 0) {
        block.cadence = cadenceVal;
      }
      const repeatVal = b.repeat === '' ? 0 : b.repeat;
      if (repeatVal > 1) {
        block.repeat = repeatVal;
      }
      if (b.groupId) {
        block.groupId = b.groupId;
      }
      return block;
    });
  }, [blocks]);

  // Calculate total duration and normalized power
  const totalDuration = useMemo(() => {
    return blocks.reduce((sum, b) => {
      const dur = b.duration === '' ? 0 : b.duration;
      return sum + dur * (b.repeat === '' ? 1 : b.repeat);
    }, 0);
  }, [blocks]);

  const normalizedPowerPct = useMemo(() => {
    if (totalDuration === 0) return 0;
    // Simple weighted average for NP approximation
    let totalWeighted = 0;
    for (const b of blocks) {
      const pLow = b.powerLow === '' ? 0 : b.powerLow / 100;
      const pHigh = b.powerHigh === '' ? pLow : b.powerHigh / 100;
      const avg = (pLow + pHigh) / 2;
      const dur = b.duration === '' ? 0 : b.duration;
      totalWeighted += avg * dur * (b.repeat === '' ? 1 : b.repeat);
    }
    return totalWeighted / totalDuration;
  }, [blocks, totalDuration]);

  // Build preview workout (expand repeat blocks for chart display)
  const previewWorkout: Workout = useMemo(() => {
    return {
      id: '__preview__',
      name: name || '自定义课程预览',
      description,
      category: 'custom',
      source: 'custom',
      sportType: 'bike',
      tags: ['custom'],
      author: 'me',
      duration_seconds: totalDuration,
      normalized_power_pct: normalizedPowerPct,
      blocks: expandBlocks(workoutBlocks),
      raw_zwo_file: '',
    };
  }, [name, description, totalDuration, normalizedPowerPct, workoutBlocks]);

  const insertBlock = (afterIndex: number) => {
    setBlocks(prev => {
      const next = [...prev];
      next.splice(afterIndex + 1, 0, { ...EMPTY_BLOCK });
      return next;
    });
  };

  const moveBlock = (fromIndex: number, toIndex: number) => {
    setBlocks(prev => {
      if (fromIndex === toIndex) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const addBlock = () => {
    setBlocks(prev => [...prev, { ...EMPTY_BLOCK }]);
  };

  const removeBlock = (index: number) => {
    setBlocks(prev => {
      const removed = prev[index];
      const next = prev.filter((_, i) => i !== index);
      // If the removed block was in a group and only 1 remains, dissolve the group
      if (removed.groupId) {
        const remainingInGroup = next.filter(b => b.groupId === removed.groupId);
        if (remainingInGroup.length <= 1) {
          return next.map(b => b.groupId === removed.groupId ? { ...b, groupId: '', repeat: '' } : b);
        }
      }
      return next;
    });
  };

  const updateBlock = (index: number, field: keyof BlockInput, value: string | number) => {
    setBlocks(prev => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  // Group consecutive blocks into a repeat group
  const groupBlocks = (startIndex: number, endIndex: number) => {
    const groupId = `grp_${Date.now()}`;
    setBlocks(prev => {
      const next = [...prev];
      // First, dissolve any existing groups these blocks belong to
      for (let i = startIndex; i <= endIndex; i++) {
        next[i] = { ...next[i], groupId: '' };
      }
      // Then assign the new group to selected range
      for (let i = startIndex; i <= endIndex; i++) {
        next[i] = { ...next[i], groupId, repeat: 2 as number | '' };
      }
      return next;
    });
  };

  // Ungroup blocks in a group
  const ungroupBlocks = (groupId: string) => {
    setBlocks(prev => prev.map(b => b.groupId === groupId ? { ...b, groupId: '', repeat: '' } : b));
  };

  // Set repeat count for a group
  const setGroupRepeat = (groupId: string, repeat: number) => {
    setBlocks(prev => prev.map(b => b.groupId === groupId ? { ...b, repeat: Math.max(2, repeat) } : b));
  };

  // Duplicate a single block and append to the end of the workout
  const duplicateBlock = (index: number) => {
    setBlocks(prev => {
      const copy = { ...prev[index] };
      // Generate a new groupId for the copy so it doesn't conflict
      if (copy.groupId) {
        copy.groupId = `grp_${Date.now()}`;
      }
      return [...prev, copy];
    });
  };

  // Duplicate a group (all blocks with the same groupId) and append to the end of the workout
  const duplicateGroup = (groupId: string) => {
    setBlocks(prev => {
      const groupBlocks = prev.filter(b => b.groupId === groupId);
      if (groupBlocks.length === 0) return prev;
      const newGroupId = `grp_${Date.now()}`;
      const copies = groupBlocks.map(b => ({ ...b, groupId: newGroupId }));
      return [...prev, ...copies];
    });
  };

  const handleSave = () => {
    if (!name.trim()) return;
    const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const workout: Workout = {
      id,
      name: name.trim(),
      description: description.trim(),
      category: 'custom',
      source: 'custom',
      sportType: 'bike',
      tags: ['custom'],
      author: 'me',
      duration_seconds: totalDuration,
      normalized_power_pct: normalizedPowerPct,
      // 保留 repeat / groupId 结构，便于同步至 Intervals.icu 原生 workout_doc 嵌套 reps
      blocks: workoutBlocks,
      raw_zwo_file: '',
      favoriteAt: new Date().toISOString(), // auto-favorite
    };
    onSave(workout);
  };

  const isValid = name.trim().length > 0 && blocks.length > 0 && totalDuration > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onCancel}>
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
      <div
        className="relative w-full max-w-3xl max-h-[90vh] bg-gray-900 border border-gray-700 rounded-xl shadow-2xl overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 pt-5 pb-4 border-b border-gray-800 flex items-center justify-between">
          <h2 className="text-xl font-bold text-white">自定义课程</h2>
          <button
            onClick={onCancel}
            className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg hover:bg-gray-700 text-gray-400 hover:text-white transition-colors"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
          {/* Name & Description */}
          <div className="space-y-3">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">课程名称 *</label>
              <input
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="例如：5组 VO2max 间歇"
                className="w-full px-4 py-2 bg-gray-800/60 border border-gray-700 rounded-lg text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 transition-colors"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">描述 / 目标</label>
              <textarea
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder="训练目标、注意事项..."
                rows={2}
                className="w-full px-4 py-2 bg-gray-800/60 border border-gray-700 rounded-lg text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 transition-colors resize-none"
              />
            </div>
          </div>

          {/* Blocks Input */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-sm font-semibold text-gray-300">训练段 (Blocks)</h4>
              <div className="flex items-center gap-2">
                <button
                  onClick={addBlock}
                  className="px-3 py-1 text-xs bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors flex items-center gap-1"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                    <path d="M10.75 4.75a.75.75 0 00-1.5 0v4.5h-4.5a.75.75 0 000 1.5h4.5v4.5a.75.75 0 001.5 0v-4.5h4.5a.75.75 0 000-1.5h-4.5v-4.5z" />
                  </svg>
                  添加段
                </button>
                {blocks.length >= 2 && !groupingState.active && (
                  <button
                    onClick={() => setGroupingState({ active: true, selectedIndices: [] })}
                    className="px-3 py-1 text-xs bg-purple-600 hover:bg-purple-500 text-white rounded-lg transition-colors flex items-center gap-1"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                      <path fillRule="evenodd" d="M4 2a2 2 0 00-2 2v12a2 2 0 002 2h12a2 2 0 002-2V4a2 2 0 00-2-2H4zm3 3a1 1 0 000 2h6a1 1 0 100-2H7zm0 4a1 1 0 100 2h6a1 1 0 100-2H7z" clipRule="evenodd" />
                    </svg>
                    组合重复
                  </button>
                )}
                {groupingState.active && (
                  <>
                    <button
                      onClick={() => {
                        if (groupingState.selectedIndices.length >= 2) {
                          const sorted = [...groupingState.selectedIndices].sort((a, b) => a - b);
                          groupBlocks(sorted[0], sorted[sorted.length - 1]);
                        }
                        setGroupingState({ active: false, selectedIndices: [] });
                      }}
                      disabled={groupingState.selectedIndices.length < 2}
                      className="px-3 py-1 text-xs bg-purple-600 hover:bg-purple-500 disabled:bg-gray-600 disabled:cursor-not-allowed text-white rounded-lg transition-colors flex items-center gap-1"
                    >
                      确认组合 ({groupingState.selectedIndices.length})
                    </button>
                    <button
                      onClick={() => setGroupingState({ active: false, selectedIndices: [] })}
                      className="px-3 py-1 text-xs bg-gray-700 hover:bg-gray-600 text-gray-300 rounded-lg transition-colors"
                    >
                      取消
                    </button>
                  </>
                )}
              </div>
            </div>

            <BlockGroupRenderer
              blocks={blocks}
              onUpdate={updateBlock}
              onRemove={removeBlock}
              onInsert={insertBlock}
              onMove={moveBlock}
              onGroup={groupBlocks}
              onUngroup={ungroupBlocks}
              onSetGroupRepeat={setGroupRepeat}
              onDuplicateBlock={duplicateBlock}
              onDuplicateGroup={duplicateGroup}
              groupingState={groupingState}
              onToggleSelect={(idx: number) => {
                setGroupingState(prev => {
                  const selected = prev.selectedIndices.includes(idx)
                    ? prev.selectedIndices.filter(i => i !== idx)
                    : [...prev.selectedIndices, idx];
                  return { ...prev, selectedIndices: selected };
                });
              }}
            />

            {blocks.length === 0 && (
              <div className="text-center py-6 text-gray-500 text-sm">
                点击"添加段"开始构建课程
              </div>
            )}
          </div>

          {/* Preview */}
          {blocks.length > 0 && totalDuration > 0 && (
            <div>
              <h4 className="text-sm font-semibold text-gray-300 mb-2">训练预览</h4>
              <div className="bg-gray-800/50 rounded-lg p-3 space-y-3">
                <div className="flex items-center gap-4 text-sm text-gray-400">
                  <span>{formatDuration(totalDuration)}</span>
                  <span>{Math.round(normalizedPowerPct * 100)}% FTP</span>
                  <span>{expandBlocks(workoutBlocks).length} 段 (展开后)</span>
                </div>
                <WorkoutBarChart workout={previewWorkout} compact={false} showDuration />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-800 flex items-center justify-between">
          <div className="text-xs text-gray-500">
            保存后将自动加入收藏
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onCancel}
              className="px-4 py-2 text-sm text-gray-400 hover:text-white transition-colors"
            >
              取消
            </button>
            <button
              onClick={handleSave}
              disabled={!isValid}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-gray-600 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors"
            >
              保存课程
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Renders blocks with group/repeat UI
function BlockGroupRenderer({
  blocks,
  onUpdate,
  onRemove,
  onInsert,
  onMove,
  onGroup,
  onUngroup,
  onSetGroupRepeat,
  onDuplicateBlock,
  onDuplicateGroup,
  groupingState,
  onToggleSelect,
}: {
  blocks: BlockInput[];
  onUpdate: (index: number, field: keyof BlockInput, value: string | number) => void;
  onRemove: (index: number) => void;
  onInsert: (afterIndex: number) => void;
  onMove: (fromIndex: number, toIndex: number) => void;
  onGroup: (startIndex: number, endIndex: number) => void;
  onUngroup: (groupId: string) => void;
  onSetGroupRepeat: (groupId: string, repeat: number) => void;
  onDuplicateBlock: (index: number) => void;
  onDuplicateGroup: (groupId: string) => void;
  groupingState: { active: boolean; selectedIndices: number[] };
  onToggleSelect: (index: number) => void;
}) {
  // Group consecutive blocks by groupId for rendering
  type Segment = { type: 'single'; idx: number } | { type: 'group'; groupId: string; indices: number[] };
  const segments: Segment[] = [];
  let i = 0;
  while (i < blocks.length) {
    if (blocks[i].groupId) {
      const gid = blocks[i].groupId;
      const indices: number[] = [];
      while (i < blocks.length && blocks[i].groupId === gid) {
        indices.push(i);
        i++;
      }
      segments.push({ type: 'group', groupId: gid, indices });
    } else {
      segments.push({ type: 'single', idx: i });
      i++;
    }
  }

  // Build sortable IDs from segments (each segment maps to block indices)
  const sortableIds = segments.map(seg => {
    if (seg.type === 'single') return `block-${seg.idx}`;
    return `group-${seg.groupId}`;
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    // Parse block indices from sortable IDs
    const parseBlockIndex = (id: string): number | null => {
      if (id.startsWith('block-')) return parseInt(id.replace('block-', ''));
      if (id.startsWith('group-')) {
        // Find the first block index of this group
        const gid = id.replace('group-', '');
        const seg = segments.find(s => s.type === 'group' && s.groupId === gid);
        if (seg && seg.type === 'group') return seg.indices[0];
      }
      return null;
    };

    const fromIdx = parseBlockIndex(String(active.id));
    const toIdx = parseBlockIndex(String(over.id));
    if (fromIdx !== null && toIdx !== null) {
      onMove(fromIdx, toIdx);
    }
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
        <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
      {segments.map((seg, si) => {
        if (seg.type === 'single') {
          const idx = seg.idx;
          const isSelected = groupingState.active && groupingState.selectedIndices.includes(idx);
          return (
            <SortableItem key={`s-${idx}`} id={`block-${idx}`}>
              {(dragHandleProps) => (
            <>
            <div className="flex items-center gap-1">
              {/* Drag handle */}
              {!groupingState.active && (
                <button
                  className="shrink-0 cursor-grab active:cursor-grabbing text-gray-600 hover:text-gray-400 p-0.5"
                  title="拖拽排序"
                  {...dragHandleProps}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                    <path d="M7 2a2 2 0 10.001 4.001A2 2 0 007 2zm0 6a2 2 0 10.001 4.001A2 2 0 007 8zm0 6a2 2 0 10.001 4.001A2 2 0 007 14zm6-8a2 2 0 10-.001-4.001A2 2 0 0013 6zm0 2a2 2 0 10.001 4.001A2 2 0 0013 8zm0 6a2 2 0 10.001 4.001A2 2 0 0013 14z" />
                  </svg>
                </button>
              )}
              {groupingState.active && (
                <button
                  onClick={() => onToggleSelect(idx)}
                  className={`shrink-0 w-5 h-5 flex items-center justify-center rounded border transition-colors ${
                    isSelected
                      ? 'bg-purple-600 border-purple-400 text-white'
                      : 'bg-gray-800 border-gray-600 hover:border-purple-400'
                  }`}
                  title={isSelected ? '取消选择' : '选择此段'}
                >
                  {isSelected && (
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3 h-3">
                      <path fillRule="evenodd" d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z" clipRule="evenodd" />
                    </svg>
                  )}
                </button>
              )}
              <div className={`flex-1 ${isSelected ? 'ring-2 ring-purple-500 rounded-lg' : ''}`}>
                <BlockEditor
                  block={blocks[idx]}
                  index={idx}
                  total={blocks.length}
                  onChange={(field, value) => onUpdate(idx, field, value)}
                  onRemove={() => onRemove(idx)}
                  onDuplicate={() => onDuplicateBlock(idx)}
                />
              </div>
              {/* Quick group button: group with next block */}
              {!groupingState.active && idx < blocks.length - 1 && !blocks[idx].groupId && !blocks[idx + 1].groupId && (
                <button
                  onClick={() => onGroup(idx, idx + 1)}
                  className="shrink-0 w-6 h-6 flex items-center justify-center rounded text-gray-600 hover:text-purple-400 hover:bg-gray-800 transition-colors"
                  title="与下一段组合"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                    <path fillRule="evenodd" d="M2 4.75A.75.75 0 012.75 4h14.5a.75.75 0 010 1.5H2.75A.75.75 0 012 4.75zm0 10.5a.75.75 0 01.75-.75h7.5a.75.75 0 010 1.5h-7.5a.75.75 0 01-.75-.75zM2 10a.75.75 0 01.75-.75h14.5a.75.75 0 010 1.5H2.75A.75.75 0 012 10z" clipRule="evenodd" />
                  </svg>
                </button>
              )}
            </div>
            {/* Insert button after block */}
            {!groupingState.active && (
              <div className="flex justify-center -my-1.5">
                <button
                  onClick={() => onInsert(idx)}
                  className="w-5 h-5 flex items-center justify-center rounded-full text-gray-600 hover:text-blue-400 hover:bg-gray-800 transition-colors"
                  title="在此段后插入新段"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                    <path d="M10.75 4.75a.75.75 0 00-1.5 0v4.5h-4.5a.75.75 0 000 1.5h4.5v4.5a.75.75 0 001.5 0v-4.5h4.5a.75.75 0 000-1.5h-4.5v-4.5z" />
                  </svg>
                </button>
              </div>
            )}
            </>
            )}
          </SortableItem>
          );
        } else {
          const { groupId, indices } = seg;
          const repeatCount = blocks[indices[0]].repeat === '' ? 1 : Number(blocks[indices[0]].repeat);
          const groupDuration = indices.reduce((s, idx) => {
            const dur = blocks[idx].duration === '' ? 0 : Number(blocks[idx].duration);
            return s + dur;
          }, 0) * repeatCount;
          return (
            <SortableItem key={`g-${si}`} id={`group-${groupId}`}>
              {(dragHandleProps) => (
            <>
            <div className="border border-purple-500/40 rounded-lg overflow-hidden">
              {/* Group header */}
              <div className="flex items-center gap-2 px-3 py-1.5 bg-purple-900/30 text-xs">
                {/* Drag handle for group */}
                {!groupingState.active && (
                  <button
                    className="shrink-0 cursor-grab active:cursor-grabbing text-gray-600 hover:text-gray-400 p-0.5"
                    title="拖拽排序"
                    {...dragHandleProps}
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                      <path d="M7 2a2 2 0 10.001 4.001A2 2 0 007 2zm0 6a2 2 0 10.001 4.001A2 2 0 007 8zm0 6a2 2 0 10.001 4.001A2 2 0 007 14zm6-8a2 2 0 10-.001-4.001A2 2 0 0013 6zm0 2a2 2 0 10.001 4.001A2 2 0 0013 8zm0 6a2 2 0 10.001 4.001A2 2 0 0013 14z" />
                    </svg>
                  </button>
                )}
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5 text-purple-400">
                  <path fillRule="evenodd" d="M4 2a2 2 0 00-2 2v12a2 2 0 002 2h12a2 2 0 002-2V4a2 2 0 00-2-2H4zm3 3a1 1 0 000 2h6a1 1 0 100-2H7zm0 4a1 1 0 100 2h6a1 1 0 100-2H7z" clipRule="evenodd" />
                </svg>
                <span className="text-purple-300 font-medium">重复组</span>
                <span className="text-gray-400">{indices.length} 段 x</span>
                <button
                  onClick={() => onSetGroupRepeat(groupId, repeatCount - 1)}
                  disabled={repeatCount <= 1}
                  className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-xs font-bold text-purple-300 bg-purple-900/50 hover:bg-purple-800/60 border border-purple-500/30 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                  title="减少重复"
                >
                  −
                </button>
                <span className="text-purple-300 font-mono text-sm min-w-[1.25rem] text-center">{repeatCount}</span>
                <button
                  onClick={() => onSetGroupRepeat(groupId, repeatCount + 1)}
                  className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-xs font-bold text-purple-300 bg-purple-900/50 hover:bg-purple-800/60 border border-purple-500/30 transition-colors"
                  title="增加重复"
                >
                  +
                </button>
                <span className="text-gray-400">次</span>
                <button
                  onClick={() => onDuplicateGroup(groupId)}
                  className="shrink-0 h-5 px-1.5 flex items-center justify-center rounded text-[10px] font-bold text-purple-400 bg-purple-900/50 hover:bg-purple-800/60 border border-purple-500/30 hover:border-purple-400 transition-colors"
                  title="复制整组"
                >
                  +1
                </button>
                <span className="text-gray-500 ml-auto">{formatDuration(groupDuration)}</span>
                <button
                  onClick={() => onUngroup(groupId)}
                  className="text-gray-500 hover:text-red-400 transition-colors p-0.5"
                  title="取消组合"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                    <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
                  </svg>
                </button>
              </div>
              {/* Group blocks */}
              <div className="space-y-1 p-2">
                {indices.map(idx => {
                  const isSelected = groupingState.active && groupingState.selectedIndices.includes(idx);
                  return (
                    <div key={idx} className="flex items-center gap-1">
                      {groupingState.active && (
                        <button
                          onClick={() => onToggleSelect(idx)}
                          className={`shrink-0 w-5 h-5 flex items-center justify-center rounded border transition-colors ${
                            isSelected
                              ? 'bg-purple-600 border-purple-400 text-white'
                              : 'bg-gray-800 border-gray-600 hover:border-purple-400'
                          }`}
                          title={isSelected ? '取消选择' : '选择此段'}
                        >
                          {isSelected && (
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3 h-3">
                              <path fillRule="evenodd" d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z" clipRule="evenodd" />
                            </svg>
                          )}
                        </button>
                      )}
                      <div className={`flex-1 ${isSelected ? 'ring-2 ring-purple-500 rounded-lg' : ''}`}>
                        <BlockEditor
                          block={blocks[idx]}
                          index={idx}
                          total={blocks.length}
                          onChange={(field, value) => onUpdate(idx, field, value)}
                          onRemove={() => onRemove(idx)}
                          compact
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            {/* Insert button after group */}
            {!groupingState.active && (
              <div className="flex justify-center -my-1.5">
                <button
                  onClick={() => onInsert(indices[indices.length - 1])}
                  className="w-5 h-5 flex items-center justify-center rounded-full text-gray-600 hover:text-blue-400 hover:bg-gray-800 transition-colors"
                  title="在此组后插入新段"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                    <path d="M10.75 4.75a.75.75 0 00-1.5 0v4.5h-4.5a.75.75 0 000 1.5h4.5v4.5a.75.75 0 001.5 0v-4.5h4.5a.75.75 0 000-1.5h-4.5v-4.5z" />
                  </svg>
                </button>
              </div>
            )}
            </>
            )}
          </SortableItem>
          );
        }
      })}
        </div>
      </SortableContext>
    </DndContext>
  );
}

// Sortable wrapper component using @dnd-kit
// dragHandleProps should be spread onto the drag handle button element
function SortableItem({ id, children }: { id: string; children: (dragHandleProps: Record<string, any>) => React.ReactNode }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 50 : 'auto',
  };

  // Combine attributes and listeners for the drag handle
  const handleProps = { ...attributes, ...listeners };

  return (
    <div ref={setNodeRef} style={style}>
      {children(handleProps)}
    </div>
  );
}


function BlockEditor({
  block,
  index,
  total,
  onChange,
  onRemove,
  onDuplicate,
  compact = false,
}: {
  block: BlockInput;
  index: number;
  total: number;
  onChange: (field: keyof BlockInput, value: string | number) => void;
  onRemove: () => void;
  onDuplicate?: () => void;
  compact?: boolean;
}) {
  const pLow = block.powerLow === '' ? 0 : block.powerLow;
  const pHigh = block.powerHigh === '' ? pLow : block.powerHigh;
  const avgPower = (pLow + pHigh) / 2;
  const zone = getZone(avgPower / 100);
  const zoneColor = ZONE_COLORS[zone];
  const isRamp = Math.abs(pHigh - pLow) > 1;

  // Duration display: convert seconds to min/sec for input
  const durationMin = block.duration === '' ? '' : Math.floor(block.duration / 60);
  const durationSec = block.duration === '' ? '' : block.duration % 60;

  const handleDurationMinChange = (val: string) => {
    if (val === '') {
      const secVal = durationSec === '' ? 0 : durationSec;
      onChange('duration', secVal === 0 ? '' : secVal);
      return;
    }
    const numVal = parseInt(val) || 0;
    const secVal = durationSec === '' ? 0 : durationSec;
    const newDuration = numVal * 60 + secVal;
    onChange('duration', newDuration === 0 ? '' : newDuration);
  };

  const handleDurationSecChange = (val: string) => {
    if (val === '') {
      const minVal = durationMin === '' ? 0 : durationMin;
      onChange('duration', minVal === 0 ? '' : minVal * 60);
      return;
    }
    const numVal = parseInt(val) || 0;
    const minVal = durationMin === '' ? 0 : durationMin;
    const newDuration = minVal * 60 + numVal;
    onChange('duration', newDuration === 0 ? '' : newDuration);
  };

  return (
    <div className={`bg-gray-800/60 border border-gray-700/50 rounded-lg p-3 ${compact ? 'p-2' : 'space-y-2'}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-2 h-6 rounded-sm" style={{ backgroundColor: zoneColor }} />
          <span className="text-sm font-medium text-gray-300">段 {index + 1}</span>
          <span className="text-xs text-gray-500">
            {avgPower > 0 ? `${Math.round(avgPower)}% FTP` : '未设功率'} · {formatDuration((block.duration === '' ? 0 : block.duration) * (block.repeat === '' ? 1 : block.repeat))}
          </span>
          {isRamp && <span className="text-xs text-yellow-500">渐变</span>}
          {typeof block.repeat === 'number' && block.repeat > 1 && !block.groupId && <span className="text-xs text-purple-400">x{block.repeat}</span>}
        </div>
        {total > 1 && (
          <button
            onClick={onRemove}
            className="text-gray-500 hover:text-red-400 transition-colors p-1"
            title="删除此段"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
              <path fillRule="evenodd" d="M8.75 1A2.75 2.75 0 006 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 10.23 1.482l.149-.022.841 10.518A2.75 2.75 0 007.596 19h4.807a2.75 2.75 0 002.742-2.53l.841-10.519.149.023a.75.75 0 00.23-1.482A41.03 41.03 0 0014 4.193V3.75A2.75 2.75 0 0011.25 1h-2.5zM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4zM8.58 7.72a.75.75 0 00-1.5.06l.3 7.5a.75.75 0 101.5-.06l-.3-7.5zm4.34.06a.75.75 0 10-1.5-.06l-.3 7.5a.75.75 0 101.5.06l.3-7.5z" clipRule="evenodd" />
            </svg>
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
        {/* Duration - Minutes */}
        <div>
          <label className="block text-[10px] text-gray-500 mb-0.5">分钟</label>
          <input
            type="number"
            min={0}
            max={120}
            step={1}
            value={durationMin}
            onChange={e => handleDurationMinChange(e.target.value)}
            className="w-full px-2 py-1 text-xs bg-gray-900 border border-gray-600 rounded text-gray-300 focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        </div>

        {/* Duration - Seconds */}
        <div>
          <label className="block text-[10px] text-gray-500 mb-0.5">秒</label>
          <input
            type="number"
            min={0}
            max={59}
            step={5}
            value={durationSec}
            onChange={e => handleDurationSecChange(e.target.value)}
            className="w-full px-2 py-1 text-xs bg-gray-900 border border-gray-600 rounded text-gray-300 focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        </div>

        {/* Power Low */}
        <div>
          <label className="block text-[10px] text-gray-500 mb-0.5">起始功率 %FTP</label>
          <input
            type="number"
            min={0}
            max={200}
            step={1}
            value={block.powerLow}
            onChange={e => {
              const val = e.target.value;
              onChange('powerLow', val === '' ? '' : (parseInt(val) || 0));
            }}
            placeholder="如70"
            className="w-full px-2 py-1 text-xs bg-gray-900 border border-gray-600 rounded text-gray-300 placeholder-gray-600 focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        </div>

        {/* Power High */}
        <div>
          <label className="block text-[10px] text-gray-500 mb-0.5">结束功率 %FTP</label>
          <input
            type="number"
            min={0}
            max={200}
            step={1}
            value={block.powerHigh}
            onChange={e => {
              const val = e.target.value;
              onChange('powerHigh', val === '' ? '' : (parseInt(val) || 0));
            }}
            placeholder="如70"
            className="w-full px-2 py-1 text-xs bg-gray-900 border border-gray-600 rounded text-gray-300 placeholder-gray-600 focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        </div>

        {/* Cadence */}
        <div>
          <label className="block text-[10px] text-gray-500 mb-0.5">踏频 (rpm)</label>
          <input
            type="number"
            min={0}
            max={200}
            step={5}
            value={block.cadence}
            onChange={e => {
              const val = e.target.value;
              onChange('cadence', val === '' ? '' : (parseInt(val) || 0));
            }}
            placeholder="不限"
            className="w-full px-2 py-1 text-xs bg-gray-900 border border-gray-600 rounded text-gray-300 placeholder-gray-600 focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        </div>

        {/* Repeat */}
        <div>
          <label className="block text-[10px] text-gray-500 mb-0.5">重复次数</label>
          <div className="flex items-center gap-1">
            <input
              type="number"
              min={1}
              max={50}
              step={1}
              value={block.repeat}
              onChange={e => {
                const val = e.target.value;
                onChange('repeat', val === '' ? '' : Math.max(1, parseInt(val) || 1));
              }}
              className="w-full px-2 py-1 text-xs bg-gray-900 border border-gray-600 rounded text-gray-300 focus:outline-none focus:border-purple-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
            {onDuplicate && (
              <button
                onClick={onDuplicate}
                className="shrink-0 h-[26px] px-1.5 flex items-center justify-center rounded text-[10px] font-bold text-blue-400 bg-blue-900/40 hover:bg-blue-800/50 border border-blue-500/30 hover:border-blue-400 transition-colors"
                title="复制此段"
              >
                +1
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
