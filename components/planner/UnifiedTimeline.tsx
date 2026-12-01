import React, { useMemo, useState, useRef, useEffect } from 'react';
import { SubjectTask, StudySession, getSubjectStyle } from '../../types';
import { useStore } from '../../context/StoreContext';
import { useFocus } from '../../context/FocusContext';
import { useUIActions } from '../../context/UIContext';
import { getLogicalDateKey } from '../../utils/streakEngine';
import {
    getOffsetMinutesFromCutoff,
    formatMinutesAtCutoffOffset,
    computeTimelineLanes,
    findNextFreeSlot,
} from '../../utils/timelineLayout';
import { formatToPersianDigits } from '../../utils';
import {
    Play,
    CheckCircle2,
    Circle,
    Clock,
    GripVertical,
    Sparkles,
    AlertTriangle,
    ZoomIn,
    Eye,
    Crosshair,
    X,
    MoreHorizontal,
    Pencil,
    Plus,
    Minus,
    CalendarOff,
    Trash2,
    Layers,
} from 'lucide-react';
import { haptics } from '../../utils/haptics';
import { createPortal } from 'react-dom';
import { useOverlayHistory } from '../../hooks/useOverlayHistory';
import { useFocusTrap } from '../../hooks/useFocusTrap';

interface UnifiedTimelineProps {
    logicalDate: string;
    tasks: SubjectTask[];
    sessions: StudySession[];
    cutoffHour?: number;
    selectedCategory?: string | null;
    onAddAtHour: (startTime: string) => void;
    onEditTask: (task: SubjectTask) => void;
}

type ZoomLevel = 'compact' | 'normal' | 'expanded';
const ZOOM_PX_PER_HOUR: Record<ZoomLevel, number> = {
    compact: 52,
    normal: 76,
    expanded: 108,
};

const SUBJECT_COLOR_CLASSES: Record<string, { bg: string; border: string; text: string; dot: string }> = {
    indigo: {
        bg: 'bg-indigo-50/95 dark:bg-indigo-950/70',
        border: 'border-indigo-300 dark:border-indigo-800/80',
        text: 'text-indigo-900 dark:text-indigo-100',
        dot: 'bg-indigo-500',
    },
    emerald: {
        bg: 'bg-emerald-50/95 dark:bg-emerald-950/70',
        border: 'border-emerald-300 dark:border-emerald-800/80',
        text: 'text-emerald-900 dark:text-emerald-100',
        dot: 'bg-emerald-500',
    },
    green: {
        bg: 'bg-emerald-50/95 dark:bg-emerald-950/70',
        border: 'border-emerald-300 dark:border-emerald-800/80',
        text: 'text-emerald-900 dark:text-emerald-100',
        dot: 'bg-emerald-500',
    },
    amber: {
        bg: 'bg-amber-50/95 dark:bg-amber-950/70',
        border: 'border-amber-300 dark:border-amber-800/80',
        text: 'text-amber-900 dark:text-amber-100',
        dot: 'bg-amber-500',
    },
    rose: {
        bg: 'bg-rose-50/95 dark:bg-rose-950/70',
        border: 'border-rose-300 dark:border-rose-800/80',
        text: 'text-rose-900 dark:text-rose-100',
        dot: 'bg-rose-500',
    },
    red: {
        bg: 'bg-rose-50/95 dark:bg-rose-950/70',
        border: 'border-rose-300 dark:border-rose-800/80',
        text: 'text-rose-900 dark:text-rose-100',
        dot: 'bg-rose-500',
    },
    sky: {
        bg: 'bg-sky-50/95 dark:bg-sky-950/70',
        border: 'border-sky-300 dark:border-sky-800/80',
        text: 'text-sky-900 dark:text-sky-100',
        dot: 'bg-sky-500',
    },
    purple: {
        bg: 'bg-purple-50/95 dark:bg-purple-950/70',
        border: 'border-purple-300 dark:border-purple-800/80',
        text: 'text-purple-900 dark:text-purple-100',
        dot: 'bg-purple-500',
    },
    violet: {
        bg: 'bg-purple-50/95 dark:bg-purple-950/70',
        border: 'border-purple-300 dark:border-purple-800/80',
        text: 'text-purple-900 dark:text-purple-100',
        dot: 'bg-purple-500',
    },
    teal: {
        bg: 'bg-teal-50/95 dark:bg-teal-950/70',
        border: 'border-teal-300 dark:border-teal-800/80',
        text: 'text-teal-900 dark:text-teal-100',
        dot: 'bg-teal-500',
    },
    blue: {
        bg: 'bg-blue-50/95 dark:bg-blue-950/70',
        border: 'border-blue-300 dark:border-blue-800/80',
        text: 'text-blue-900 dark:text-blue-100',
        dot: 'bg-blue-500',
    },
    orange: {
        bg: 'bg-orange-50/95 dark:bg-orange-950/70',
        border: 'border-orange-300 dark:border-orange-800/80',
        text: 'text-orange-900 dark:text-orange-100',
        dot: 'bg-orange-500',
    },
    slate: {
        bg: 'bg-slate-50/95 dark:bg-slate-900/80',
        border: 'border-slate-300 dark:border-slate-700',
        text: 'text-slate-900 dark:text-slate-100',
        dot: 'bg-slate-500',
    },
    gray: {
        bg: 'bg-gray-50/95 dark:bg-gray-900/80',
        border: 'border-gray-300 dark:border-gray-700',
        text: 'text-gray-900 dark:text-gray-100',
        dot: 'bg-gray-500',
    },
};

const getStaticSubjectClasses = (colorName?: string) => {
    if (!colorName) return SUBJECT_COLOR_CLASSES.indigo;
    return SUBJECT_COLOR_CLASSES[colorName] || SUBJECT_COLOR_CLASSES.indigo;
};

export const UnifiedTimeline: React.FC<UnifiedTimelineProps> = ({
    logicalDate,
    tasks,
    sessions,
    cutoffHour = 5,
    selectedCategory = null,
    onAddAtHour,
    onEditTask,
}) => {
    const { toggleTask, updateTask, deleteTask, settings } = useStore();
    const { startFocusForTask } = useFocus();
    const { showToast } = useUIActions();

    const [zoom, setZoom] = useState<ZoomLevel>('normal');
    const [showActualTrack, setShowActualTrack] = useState<boolean>(true);
    const [dragHoverTime, setDragHoverTime] = useState<string | null>(null);
    const [dragHoverTopPx, setDragHoverTopPx] = useState<number>(0);
    const [resizingState, setResizingState] = useState<{ taskId: string; previewDuration: number } | null>(null);
    const [draggingBlockState, setDraggingBlockState] = useState<{
        taskId: string;
        previewOffset: number;
        previewTime: string;
    } | null>(null);
    const [overlapSheetTasks, setOverlapSheetTasks] = useState<SubjectTask[] | null>(null);
    const [nowTick, setNowTick] = useState<Date>(() => new Date());
    const [actionSheetTaskId, setActionSheetTaskId] = useState<string | null>(null);

    const actionSheetTask = useMemo(
        () => (actionSheetTaskId ? tasks.find((t) => t.id === actionSheetTaskId) || null : null),
        [actionSheetTaskId, tasks]
    );

    const actionSheetRef = useRef<HTMLDivElement>(null);
    const overlapSheetRef = useRef<HTMLDivElement>(null);

    useOverlayHistory(Boolean(actionSheetTask), () => setActionSheetTaskId(null), 'timeline-block-sheet');
    useFocusTrap(actionSheetRef, {
        isActive: Boolean(actionSheetTask),
        onEscape: () => setActionSheetTaskId(null),
    });

    useOverlayHistory(Boolean(overlapSheetTasks), () => setOverlapSheetTasks(null), 'timeline-overlap-sheet');
    useFocusTrap(overlapSheetRef, {
        isActive: Boolean(overlapSheetTasks),
        onEscape: () => setOverlapSheetTasks(null),
    });

    const shiftTaskStartTime = (task: SubjectTask, deltaMins: number) => {
        const currentOffset = getOffsetMinutesFromCutoff(task.startTime || '09:00', cutoffHour);
        const nextOffset = Math.max(0, Math.min(1425, currentOffset + deltaMins));
        const nextTime = formatMinutesAtCutoffOffset(nextOffset, cutoffHour, 15);
        updateTask({ ...task, startTime: nextTime });
    };

    const canvasRef = useRef<HTMLDivElement | null>(null);
    const nowLineRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        const tick = () => {
            if (!document.hidden) {
                setNowTick(new Date());
            }
        };
        const timer = setInterval(tick, 30000);
        const onVis = () => {
            if (!document.hidden) setNowTick(new Date());
        };
        document.addEventListener('visibilitychange', onVis);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVis);
        };
    }, []);

    const hourHeight = ZOOM_PX_PER_HOUR[zoom];
    const pxPerMin = hourHeight / 60;
    const totalCanvasHeight = 24 * hourHeight;

    const isToday = logicalDate === getLogicalDateKey(nowTick, cutoffHour);
    const nowTimeStr = `${String(nowTick.getHours()).padStart(2, '0')}:${String(nowTick.getMinutes()).padStart(2, '0')}`;
    const nowOffsetMins = getOffsetMinutesFromCutoff(nowTimeStr, cutoffHour);
    const nowTopPx = nowOffsetMins * pxPerMin;

    const matchCategory = (task: SubjectTask): boolean => {
        if (!selectedCategory) return true;
        const normalized = `${task.subject} ${task.topic} ${task.details || ''}`.toLowerCase();
        if (selectedCategory === 'deep') {
            return task.studyType === 'study' || task.studyType === 'task' || task.priority === 'high' || !!task.isMIT;
        }
        if (selectedCategory === 'test') {
            return (
                task.studyType === 'exam' ||
                task.studyType === 'test_educational' ||
                task.studyType === 'test_speed' ||
                !!task.testRange ||
                normalized.includes('تست')
            );
        }
        if (selectedCategory === 'fitness') {
            return normalized.includes('ورزش') || normalized.includes('بدن') || normalized.includes('سلامت') || normalized.includes('fitness');
        }
        if (selectedCategory === 'rest') {
            return task.studyType === 'review' || normalized.includes('استراحت') || normalized.includes('خواب') || normalized.includes('تفریح');
        }
        return true;
    };

    const { scheduledTasks, unscheduledTasks } = useMemo(() => {
        const dayTasks = tasks.filter((t) => t.date === logicalDate && matchCategory(t));
        const scheduled: SubjectTask[] = [];
        const free: SubjectTask[] = [];
        dayTasks.forEach((t) => {
            if (t.startTime) scheduled.push(t);
            else free.push(t);
        });
        return { scheduledTasks: scheduled, unscheduledTasks: free };
    }, [tasks, logicalDate, selectedCategory]);

    const positionedTasks = useMemo(() => {
        const spans = scheduledTasks.map((t) => {
            const startOffset =
                draggingBlockState?.taskId === t.id
                    ? draggingBlockState.previewOffset
                    : getOffsetMinutesFromCutoff(t.startTime || '08:00', cutoffHour);
            const effectiveDuration =
                resizingState?.taskId === t.id ? resizingState.previewDuration : Math.max(15, t.durationMinutes ?? 60);
            return {
                id: t.id,
                startOffset,
                endOffset: Math.min(1440, startOffset + effectiveDuration),
                data: t,
            };
        });
        return computeTimelineLanes(spans);
    }, [scheduledTasks, cutoffHour, resizingState, draggingBlockState]);

    // Collapse 3+ concurrent tasks cleanly into at most 2 readable lanes + interactive overflow cluster chips
    const { visibleTaskBlocks, overflowClusters } = useMemo(() => {
        const visible = positionedTasks.filter((p) => p.laneIndex < 2);
        const hidden = positionedTasks.filter((p) => p.laneIndex >= 2);
        const clusters: Array<{
            id: string;
            topOffset: number;
            tasks: SubjectTask[];
        }> = [];

        hidden.forEach((item) => {
            const existing = clusters.find((c) => Math.abs(c.topOffset - item.startOffset) < 45);
            if (existing) {
                if (!existing.tasks.some((x) => x.id === item.data.id)) {
                    existing.tasks.push(item.data);
                }
            } else {
                const overlappingAll = positionedTasks
                    .filter((p) => p.startOffset < item.endOffset && p.endOffset > item.startOffset)
                    .map((p) => p.data);
                clusters.push({
                    id: `cluster_${item.id}`,
                    topOffset: item.startOffset,
                    tasks: overlappingAll.length > 0 ? overlappingAll : [item.data],
                });
            }
        });

        return { visibleTaskBlocks: visible, overflowClusters: clusters };
    }, [positionedTasks]);

    const matchSessionCategory = (session: StudySession): boolean => {
        if (!selectedCategory) return true;
        const linkedTask = session.taskId ? tasks.find((t) => t.id === session.taskId) : undefined;
        if (linkedTask) return matchCategory(linkedTask);
        const normalized = `${session.subjectName} ${session.taskTitle || ''}`.toLowerCase();
        if (selectedCategory === 'deep') {
            return !normalized.includes('ورزش') && !normalized.includes('استراحت') && !normalized.includes('خواب');
        }
        if (selectedCategory === 'test') {
            return normalized.includes('تست') || normalized.includes('آزمون');
        }
        if (selectedCategory === 'fitness') {
            return normalized.includes('ورزش') || normalized.includes('بدن') || normalized.includes('سلامت') || normalized.includes('fitness');
        }
        if (selectedCategory === 'rest') {
            return normalized.includes('استراحت') || normalized.includes('خواب') || normalized.includes('تفریح') || normalized.includes('مرور');
        }
        return true;
    };

    const positionedSessions = useMemo(() => {
        const daySessions = sessions.filter(
            (s) =>
                (s.logicalDate || getLogicalDateKey(s.startedAt, cutoffHour)) === logicalDate &&
                matchSessionCategory(s)
        );
        const spans: Array<{ id: string; startOffset: number; endOffset: number; data: StudySession & { spanMinutes: number } }> = [];
        daySessions.forEach((s) => {
            if (s.activeSegments && s.activeSegments.length > 0) {
                s.activeSegments.forEach((seg, idx) => {
                    const startMs = typeof seg.startedAt === 'number' ? seg.startedAt : new Date(seg.startedAt).getTime();
                    const endMs = typeof seg.endedAt === 'number' ? seg.endedAt : new Date(seg.endedAt).getTime();
                    const segDur = Math.max(0, (Number.isFinite(endMs) ? endMs : 0) - (Number.isFinite(startMs) ? startMs : 0));
                    if (segDur <= 0) return;
                    const d = new Date(startMs);
                    const wallStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                    const startOffset = getOffsetMinutesFromCutoff(wallStr, cutoffHour);
                    const mins = Math.max(10, Math.round(segDur / 60000));
                    spans.push({
                        id: `${s.id}__seg_${idx}`,
                        startOffset,
                        endOffset: Math.min(1440, startOffset + mins),
                        data: { ...s, spanMinutes: Math.max(1, Math.round(segDur / 60000)) },
                    });
                });
            } else {
                const d = new Date(s.startedAt);
                const wallStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                const startOffset = getOffsetMinutesFromCutoff(wallStr, cutoffHour);
                const mins = Math.max(10, Math.round((s.durationSeconds || 0) / 60));
                spans.push({
                    id: s.id,
                    startOffset,
                    endOffset: Math.min(1440, startOffset + mins),
                    data: { ...s, spanMinutes: Math.max(1, Math.round((s.durationSeconds || 0) / 60)) },
                });
            }
        });
        return computeTimelineLanes(spans);
    }, [sessions, tasks, logicalDate, cutoffHour, selectedCategory]);

    const conflictCount = useMemo(
        () => positionedTasks.filter((p) => p.hasConflict).length,
        [positionedTasks]
    );

    const hoursOrder = useMemo(() => Array.from({ length: 24 }, (_, i) => (cutoffHour + i) % 24), [cutoffHour]);

    const pointerYToSnappedTime = (clientY: number): { timeStr: string; topPx: number } => {
        const el = canvasRef.current;
        if (!el) return { timeStr: '09:00', topPx: 0 };
        const rect = el.getBoundingClientRect();
        const relY = Math.max(0, Math.min(totalCanvasHeight - 10, clientY - rect.top));
        const rawOffsetMins = relY / pxPerMin;
        const snappedOffset = Math.max(0, Math.min(1425, Math.round(rawOffsetMins / 15) * 15));
        return {
            timeStr: formatMinutesAtCutoffOffset(snappedOffset, cutoffHour, 15),
            topPx: snappedOffset * pxPerMin,
        };
    };

    const handleCanvasDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const { timeStr, topPx } = pointerYToSnappedTime(e.clientY);
        setDragHoverTime(timeStr);
        setDragHoverTopPx(topPx);
    };

    const handleCanvasDrop = (e: React.DragEvent) => {
        e.preventDefault();
        const taskId = e.dataTransfer.getData('text/plain');
        const { timeStr } = pointerYToSnappedTime(e.clientY);
        setDragHoverTime(null);
        if (!taskId) return;
        const target = tasks.find((t) => t.id === taskId);
        if (!target) return;
        updateTask({ ...target, startTime: timeStr });
    };

    const startDragBlock = (e: React.PointerEvent, task: SubjectTask) => {
        e.stopPropagation();
        e.preventDefault();
        const startY = e.clientY;
        const initialOffset = getOffsetMinutesFromCutoff(task.startTime || '09:00', cutoffHour);
        let lastOffset = initialOffset;
        let lastTime = formatMinutesAtCutoffOffset(initialOffset, cutoffHour, 15);
        setDraggingBlockState({
            taskId: task.id,
            previewOffset: initialOffset,
            previewTime: lastTime,
        });
        haptics.light();

        const onMove = (ev: PointerEvent) => {
            const deltaY = ev.clientY - startY;
            const deltaMins = Math.round(deltaY / pxPerMin / 15) * 15;
            const nextOffset = Math.max(0, Math.min(1425, initialOffset + deltaMins));
            if (nextOffset !== lastOffset) {
                lastOffset = nextOffset;
                lastTime = formatMinutesAtCutoffOffset(nextOffset, cutoffHour, 15);
                haptics.selection();
                setDraggingBlockState({
                    taskId: task.id,
                    previewOffset: nextOffset,
                    previewTime: lastTime,
                });
            }
        };

        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            setDraggingBlockState(null);
            if (lastOffset !== initialOffset) {
                haptics.success();
                updateTask({ ...task, startTime: lastTime });
                showToast(`زمان‌بندی به ${lastTime} منتقل شد`, 'success');
            }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    };

    const startResizeBlock = (e: React.PointerEvent, task: SubjectTask) => {
        e.stopPropagation();
        e.preventDefault();
        const startY = e.clientY;
        const initialDur = Math.max(15, task.durationMinutes ?? 60);
        let prevDur = initialDur;
        setResizingState({ taskId: task.id, previewDuration: initialDur });
        haptics.light();

        const onMove = (ev: PointerEvent) => {
            const deltaY = ev.clientY - startY;
            const deltaMins = Math.round((deltaY / pxPerMin) / 15) * 15;
            const nextDur = Math.max(15, Math.min(480, initialDur + deltaMins));
            if (nextDur !== prevDur) {
                prevDur = nextDur;
                haptics.selection();
            }
            setResizingState({ taskId: task.id, previewDuration: nextDur });
        };

        const onUp = (ev: PointerEvent) => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            const deltaY = ev.clientY - startY;
            const deltaMins = Math.round((deltaY / pxPerMin) / 15) * 15;
            const finalDur = Math.max(15, Math.min(480, initialDur + deltaMins));
            setResizingState(null);
            if (finalDur !== initialDur) {
                haptics.success();
                updateTask({ ...task, durationMinutes: finalDur });
            }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    };

    const handleAutoScheduleSingle = (task: SubjectTask) => {
        const minOffset = isToday ? nowOffsetMins : getOffsetMinutesFromCutoff('08:00', cutoffHour);
        const slot = findNextFreeSlot(tasks, logicalDate, task.durationMinutes ?? 60, minOffset, cutoffHour);
        updateTask({ ...task, startTime: slot });
        showToast(`«${task.topic}» در ساعت ${slot} قرار گرفت.`, 'success');
    };

    const handleAutoScheduleAll = () => {
        if (unscheduledTasks.length === 0) return;
        const working = [...tasks];
        let minOffset = isToday ? nowOffsetMins : getOffsetMinutesFromCutoff('08:00', cutoffHour);
        let count = 0;

        unscheduledTasks.forEach((task) => {
            const slot = findNextFreeSlot(working, logicalDate, task.durationMinutes ?? 60, minOffset, cutoffHour);
            const updated: SubjectTask = { ...task, startTime: slot };
            const idx = working.findIndex((x) => x.id === task.id);
            if (idx !== -1) working[idx] = updated;
            updateTask(updated);
            minOffset = getOffsetMinutesFromCutoff(slot, cutoffHour) + (task.durationMinutes ?? 60);
            count++;
        });

        showToast(`${formatToPersianDigits(count)} کار به صورت خودکار در فضاهای خالی زمان‌بندی شد.`, 'success');
    };

    const scrollToNow = () => {
        nowLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };

    return (
        <div className="space-y-4">
            {/* Unscheduled Backlog Tray (Compact Semantic Surface + One-click Smart Slot Fit) */}
            {unscheduledTasks.length > 0 && (
                <div className="bg-[var(--surface-elevated)] border border-amber-500/30 squircle-md p-3.5 space-y-2.5 shadow-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                            <Sparkles size={14} aria-hidden="true" />
                            کارهای بدون ساعت امروز ({formatToPersianDigits(unscheduledTasks.length)})
                        </h3>
                        <button
                            type="button"
                            onClick={handleAutoScheduleAll}
                            className="min-h-[36px] px-3 py-1 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-xs transition flex items-center gap-1 cursor-pointer"
                        >
                            <Sparkles size={12} aria-hidden="true" /> چیدمان خودکار همه
                        </button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {unscheduledTasks.map((t) => {
                            const st = getSubjectStyle(t.subject);
                            return (
                                <div
                                    key={t.id}
                                    draggable
                                    onDragStart={(e) => {
                                        e.dataTransfer.setData('text/plain', t.id);
                                        e.dataTransfer.effectAllowed = 'move';
                                    }}
                                    className="flex items-center gap-2 bg-surface-container-low px-3 py-1.5 rounded-2xl border border-[var(--border-subtle)] text-xs cursor-grab active:cursor-grabbing hover:border-primary transition"
                                >
                                    <GripVertical size={13} className="text-[var(--text-tertiary)] shrink-0" />
                                    <button
                                        type="button"
                                        onClick={() => onEditTask(t)}
                                        className="font-bold text-on-surface hover:underline truncate max-w-[130px] cursor-pointer"
                                    >
                                        {t.topic}
                                    </button>
                                    <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">({formatToPersianDigits(t.durationMinutes ?? 60)}&apos;)</span>
                                    <button
                                        type="button"
                                        onClick={() => handleAutoScheduleSingle(t)}
                                        className="text-[11px] px-2.5 py-1 rounded-lg bg-primary-fixed text-on-primary-fixed font-bold hover:brightness-95 transition cursor-pointer"
                                        title="یافتن اولین وقت خالی"
                                    >
                                        وقت خالی
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => startFocusForTask(t)}
                                        className="p-1.5 rounded-lg bg-primary text-on-primary hover:brightness-110 transition cursor-pointer"
                                        title="شروع تمرکز"
                                    >
                                        <Play size={11} fill="currentColor" />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* Empty Guidance Banner when day has no tasks */}
            {scheduledTasks.length === 0 && unscheduledTasks.length === 0 && (
                <div className="bg-[var(--surface-elevated)] rounded-2xl border border-dashed border-[var(--border-strong)] p-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-start">
                    <div>
                        <p className="text-sm font-bold text-on-surface">هنوز بلوک زمانی برای این روز چیده نشده است</p>
                        <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                            روی هر ساعت از تایم‌لاین بزنید یا دکمه ثبت سریع را انتخاب کنید.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={() => onAddAtHour('09:00')}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold flex items-center gap-1.5 hover:brightness-110 transition cursor-pointer shrink-0"
                    >
                        <Plus size={16} aria-hidden="true" />
                        افزودن اولین بلوک
                    </button>
                </div>
            )}

            {/* Proportional 24h Calendar Canvas */}
            <div className="bg-[var(--surface-elevated)] rounded-3xl border border-[var(--border-subtle)] shadow-xs overflow-hidden">
                {/* Column Header */}
                <div className="flex border-b border-[var(--border-subtle)] bg-surface-container-low text-xs font-bold text-[var(--text-secondary)]">
                    <div className="w-16 shrink-0 py-2.5 text-center border-e border-[var(--border-subtle)]">ساعت</div>
                    <div className="flex-1 py-2 px-3 sm:px-4 flex justify-between items-center gap-2 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="whitespace-nowrap">برنامه زمان‌بندی‌شده</span>
                            {conflictCount > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-error-container text-error text-[10px] font-semibold">
                                    <AlertTriangle size={11} aria-hidden="true" />
                                    {formatToPersianDigits(conflictCount)} هم‌پوشانی
                                </span>
                            )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                            {isToday && (
                                <button
                                    type="button"
                                    onClick={scrollToNow}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/10 text-rose-500 border border-rose-500/20 text-[11px] font-semibold cursor-pointer hover:bg-rose-500/15 transition-colors"
                                >
                                    <Crosshair size={12} aria-hidden="true" />
                                    الان
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setZoom((z) => (z === 'normal' ? 'expanded' : z === 'expanded' ? 'compact' : 'normal'))}
                                title="تغییر تراکم نمایش"
                                aria-label="تغییر تراکم نمایش"
                                className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--surface-elevated)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:text-on-surface cursor-pointer"
                            >
                                <ZoomIn size={12} aria-hidden="true" />
                                {zoom === 'compact' ? 'فشرده' : zoom === 'expanded' ? 'بزرگ' : 'متعادل'}
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowActualTrack(!showActualTrack)}
                                title="نمایش یا مخفی کردن ستون واقعی"
                                className={`hidden md:inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] border cursor-pointer transition ${
                                    showActualTrack
                                        ? 'bg-secondary-container/45 border-secondary/30 text-secondary'
                                        : 'bg-[var(--surface-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
                                }`}
                            >
                                <Eye size={12} aria-hidden="true" />
                                واقعی ({formatToPersianDigits(positionedSessions.length)})
                            </button>
                        </div>
                    </div>
                    {showActualTrack && (
                        <div className="hidden md:flex w-52 shrink-0 py-2.5 px-3 border-s border-[var(--border-subtle)] justify-center text-secondary font-bold">
                            عملکرد واقعی ثبت‌شده
                        </div>
                    )}
                </div>

                {/* Scrollable 24h Canvas */}
                <div className="max-h-[680px] overflow-y-auto custom-scrollbar">
                    <div className="flex relative" style={{ height: totalCanvasHeight }}>
                        {/* Hour Axis Gutter */}
                        <div className="w-16 shrink-0 border-s border-[var(--border-subtle)] relative bg-surface-container-low/40 select-none">
                            {hoursOrder.map((h, idx) => (
                                <div
                                    key={h}
                                    style={{ top: idx * hourHeight, height: hourHeight }}
                                    className="absolute right-0 left-0 border-b border-[var(--border-subtle)] flex items-start justify-center pt-1"
                                >
                                    <span className="text-xs font-mono font-bold text-[var(--text-secondary)]">
                                        {String(h).padStart(2, '0')}:00
                                    </span>
                                </div>
                            ))}
                        </div>

                        {/* Interactive Main Planned Canvas */}
                        <div
                            ref={canvasRef}
                            onDragOver={handleCanvasDragOver}
                            onDragLeave={() => setDragHoverTime(null)}
                            onDrop={handleCanvasDrop}
                            onClick={(e) => {
                                if (e.target !== canvasRef.current && !(e.target as HTMLElement).dataset.bgSlot) return;
                                const { timeStr } = pointerYToSnappedTime(e.clientY);
                                onAddAtHour(timeStr);
                            }}
                            className="flex-1 relative cursor-crosshair select-none"
                        >
                            {/* Hour & 30-min grid lines */}
                            {hoursOrder.map((h, idx) => (
                                <div
                                    key={h}
                                    data-bg-slot="true"
                                    style={{ top: idx * hourHeight, height: hourHeight }}
                                    className="group absolute right-0 left-0 border-b border-gray-100 dark:border-gray-700/60 hover:bg-indigo-50/20 dark:hover:bg-indigo-950/10 transition-colors"
                                >
                                    {/* 30m midpoint dashed rule */}
                                    <div
                                        data-bg-slot="true"
                                        className="absolute right-0 left-0 top-1/2 border-t border-dashed border-gray-100/70 dark:border-gray-700/30 pointer-events-none"
                                    />
                                    <span className="opacity-0 group-hover:opacity-100 pointer-events-none text-[11px] font-bold text-indigo-400 absolute left-3 top-1">
                                        + افزودن در {String(h).padStart(2, '0')}:00
                                    </span>
                                </div>
                            ))}

                            {/* Drag Hover Guide */}
                            {dragHoverTime && (
                                <div
                                    style={{ top: dragHoverTopPx }}
                                    className="pointer-events-none absolute right-0 left-0 border-t-2 border-dashed border-primary z-30 flex items-center"
                                >
                                    <span className="bg-primary text-on-primary text-[11px] font-mono font-semibold px-2 py-0.5 rounded-s-lg shadow-xs">
                                        {dragHoverTime}
                                    </span>
                                </div>
                            )}

                            {/* Live Current-Time Indicator Line */}
                            {isToday && (
                                <div
                                    ref={nowLineRef}
                                    style={{ top: nowTopPx }}
                                    className="pointer-events-none absolute right-0 left-0 z-20 flex items-center"
                                >
                                    <div className="w-2.5 h-2.5 rounded-full bg-rose-500 -me-1" />
                                    <div className="flex-1 h-[1.5px] bg-rose-500/80" />
                                    <span className="bg-rose-500 text-white text-[11px] font-mono font-semibold px-1.5 py-0.5 rounded-e-md ms-2 shadow-xs">
                                        الان {nowTimeStr}
                                    </span>
                                </div>
                            )}

                            {/* Scheduled Task Blocks (Max 2 Readable Lanes + Touch Drag/Resize + Cluster Overflow) */}
                            {visibleTaskBlocks.map((item) => {
                                const t = item.data;
                                const st = getSubjectStyle(t.subject);
                                const colorStyle = getStaticSubjectClasses(st.color);
                                const top = item.startOffset * pxPerMin;
                                const dur = item.endOffset - item.startOffset;
                                const height = Math.max(44, dur * pxPerMin - 2);
                                const effectiveLaneCount = Math.min(2, item.laneCount);
                                const widthPct = 100 / effectiveLaneCount;
                                const rightPct = item.laneIndex * widthPct;
                                const isDraggingThis = draggingBlockState?.taskId === t.id;
                                const isResizingThis = resizingState?.taskId === t.id;
                                const displayStartTime = isDraggingThis
                                    ? draggingBlockState!.previewTime
                                    : t.startTime || '';

                                return (
                                    <div
                                        key={t.id}
                                        draggable={resizingState?.taskId !== t.id && !isDraggingThis}
                                        onDragStart={(e) => {
                                            e.dataTransfer.setData('text/plain', t.id);
                                            e.dataTransfer.effectAllowed = 'move';
                                        }}
                                        onClick={(e) => e.stopPropagation()}
                                        style={{
                                            top,
                                            height,
                                            right: `calc(${rightPct}% + 4px)`,
                                            width: `calc(${widthPct}% - 8px)`,
                                        }}
                                        className={`group absolute rounded-2xl border shadow-sm transition-[border-color,background-color,transform] duration-150 hover:border-[var(--border-strong)] flex flex-col justify-between overflow-hidden ${
                                            isDraggingThis || isResizingThis
                                                ? 'z-30 ring-2 ring-primary shadow-lg scale-[1.01]'
                                                : 'z-10'
                                        } ${
                                            t.isCompleted
                                                ? 'bg-emerald-50/90 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 opacity-85 text-emerald-950 dark:text-emerald-100'
                                                : item.hasConflict
                                                  ? `${colorStyle.bg} border-rose-400 ring-1 ring-rose-400/50 ${colorStyle.text}`
                                                  : `${colorStyle.bg} ${colorStyle.border} ${colorStyle.text}`
                                        }`}
                                    >
                                        <div className="p-1.5 sm:p-2 flex items-start justify-between gap-1 min-h-0">
                                            <div className="flex items-start gap-1 min-w-0">
                                                {/* Touch-First Vertical Drag Handle (15-min Snap) */}
                                                <button
                                                    type="button"
                                                    onPointerDown={(e) => startDragBlock(e, t)}
                                                    aria-label={`جابجایی زمانی ${t.topic}`}
                                                    title="بکشید تا ساعت تغییر کند"
                                                    className="min-w-[26px] min-h-[28px] -ms-0.5 flex items-center justify-center rounded-lg text-[var(--text-tertiary)] hover:text-primary hover:bg-black/5 dark:hover:bg-white/10 touch-none cursor-grab active:cursor-grabbing shrink-0"
                                                >
                                                    <GripVertical size={13} aria-hidden="true" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => toggleTask(t.id)}
                                                    aria-label={t.isCompleted ? `لغو تکمیل ${t.topic}` : `تکمیل ${t.topic}`}
                                                    className="p-0.5 shrink-0 min-w-[26px] min-h-[28px] flex items-center justify-center cursor-pointer"
                                                >
                                                    {t.isCompleted ? (
                                                        <CheckCircle2 size={15} className="text-emerald-500" />
                                                    ) : (
                                                        <Circle size={15} className="text-[var(--text-secondary)] hover:text-primary" />
                                                    )}
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setActionSheetTaskId(t.id)}
                                                    className="text-start min-w-0 cursor-pointer"
                                                >
                                                    <div className="text-[11px] sm:text-xs font-semibold text-on-surface flex items-center gap-1 truncate">
                                                        <span className="shrink-0">{st.icon}</span>
                                                        <span className={t.isCompleted ? 'line-through truncate' : 'truncate'}>{t.topic}</span>
                                                        {t.isMIT && (
                                                            <span className="text-[10px] px-1 py-0.5 rounded bg-amber-400 text-amber-950 font-semibold shrink-0">
                                                                <bdi dir="ltr">MIT</bdi>
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-[10px] sm:text-[11px] text-[var(--text-secondary)] flex items-center gap-1 truncate tabular-nums">
                                                        {effectiveLaneCount === 1 && (
                                                            <>
                                                                <span className="truncate">{t.subject}</span>
                                                                <span aria-hidden="true">·</span>
                                                            </>
                                                        )}
                                                        <span dir="ltr" className={isDraggingThis ? 'text-primary font-semibold' : ''}>
                                                            {formatToPersianDigits(displayStartTime)}
                                                        </span>
                                                        <span className={isResizingThis ? 'text-primary font-semibold' : ''}>
                                                            ({formatToPersianDigits(dur)}′)
                                                        </span>
                                                    </div>
                                                </button>
                                            </div>

                                            {/* Quick inline controls (Touch-accessible + Desktop hover shortcuts) */}
                                            <div className="flex items-center gap-0.5 shrink-0">
                                                <div className="hidden md:group-hover:flex items-center gap-0.5 bg-[var(--surface-elevated)] rounded-lg p-0.5 border border-[var(--border-subtle)]">
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            updateTask({
                                                                ...t,
                                                                durationMinutes: Math.max(15, dur - 15),
                                                            })
                                                        }
                                                        aria-label="۱۵ دقیقه کمتر"
                                                        className="px-1.5 py-0.5 text-[11px] font-bold text-[var(--text-secondary)] hover:text-rose-500 cursor-pointer"
                                                        title="۱۵ دقیقه کمتر"
                                                    >
                                                        -۱۵
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            updateTask({
                                                                ...t,
                                                                durationMinutes: Math.min(480, dur + 15),
                                                            })
                                                        }
                                                        aria-label="۱۵ دقیقه بیشتر"
                                                        className="px-1.5 py-0.5 text-[11px] font-bold text-[var(--text-secondary)] hover:text-primary cursor-pointer"
                                                        title="۱۵ دقیقه بیشتر"
                                                    >
                                                        +۱۵
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => updateTask({ ...t, startTime: undefined })}
                                                        aria-label="حذف ساعت و بازگشت به لیست بدون زمان"
                                                        className="p-1 text-[var(--text-secondary)] hover:text-rose-500 cursor-pointer"
                                                        title="حذف ساعت و بازگشت به لیست بدون زمان"
                                                    >
                                                        <X size={12} />
                                                    </button>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => setActionSheetTaskId(t.id)}
                                                    aria-label={`تنظیمات و تغییر زمان ${t.topic}`}
                                                    className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-lg bg-surface-container-low/90 text-on-surface hover:bg-surface-container transition cursor-pointer"
                                                    title="تغییر زمان و عملیات"
                                                >
                                                    <MoreHorizontal size={14} />
                                                </button>
                                                {!t.isCompleted && effectiveLaneCount === 1 && (
                                                    <button
                                                        type="button"
                                                        onClick={() => startFocusForTask(t)}
                                                        aria-label={`شروع تمرکز روی ${t.topic}`}
                                                        className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-lg bg-primary text-on-primary hover:brightness-110 shadow-xs cursor-pointer"
                                                        title="شروع تمرکز"
                                                    >
                                                        <Play size={12} fill="currentColor" />
                                                    </button>
                                                )}
                                            </div>
                                        </div>

                                        {/* Always-Touchable Bottom Drag-Resize Handle */}
                                        <div
                                            onPointerDown={(e) => startResizeBlock(e, t)}
                                            title="بکشید تا مدت زمان تغییر کند"
                                            className="h-3.5 sm:h-3 w-full touch-none cursor-ns-resize flex items-center justify-center bg-black/[0.04] dark:bg-white/[0.06] opacity-80 sm:opacity-45 group-hover:opacity-100 transition-opacity"
                                        >
                                            <span className="w-8 h-1 rounded-full bg-[var(--text-tertiary)]/55" />
                                        </div>
                                    </div>
                                );
                            })}

                            {/* Overflow Cluster Badges for 3+ Concurrent Tasks on Mobile & Desktop */}
                            {overflowClusters.map((cluster) => (
                                <button
                                    key={cluster.id}
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        haptics.light();
                                        setOverlapSheetTasks(cluster.tasks);
                                    }}
                                    style={{
                                        top: cluster.topOffset * pxPerMin + 4,
                                        left: 10,
                                    }}
                                    className="absolute z-20 min-h-[32px] px-2.5 py-1 rounded-xl bg-primary text-on-primary shadow-sm border border-white/20 text-[11px] font-semibold flex items-center gap-1 hover:brightness-110 transition-opacity cursor-pointer tabular-nums"
                                >
                                    <Layers size={12} aria-hidden="true" />
                                    +{formatToPersianDigits(Math.max(1, cluster.tasks.length - 2))} هم‌زمان
                                </button>
                            ))}
                        </div>

                        {/* Companion Track: Real Focus Sessions Side-by-Side */}
                        {showActualTrack && (
                            <div className="hidden md:block w-52 shrink-0 border-e border-gray-100 dark:border-gray-700 relative bg-emerald-50/15 dark:bg-emerald-950/10">
                                {hoursOrder.map((h, idx) => (
                                    <div
                                        key={`act_bg_${h}`}
                                        style={{ top: idx * hourHeight, height: hourHeight }}
                                        className="absolute right-0 left-0 border-b border-gray-100/70 dark:border-gray-700/40 pointer-events-none"
                                    />
                                ))}

                                {positionedSessions.map((item) => {
                                    const s = item.data;
                                    const top = item.startOffset * pxPerMin;
                                    const mins = item.endOffset - item.startOffset;
                                    const height = Math.max(26, mins * pxPerMin - 2);
                                    const widthPct = 100 / item.laneCount;
                                    const rightPct = item.laneIndex * widthPct;

                                    return (
                                        <div
                                            key={item.id}
                                            style={{
                                                top,
                                                height,
                                                right: `calc(${rightPct}% + 4px)`,
                                                width: `calc(${widthPct}% - 8px)`,
                                            }}
                                            title={`${s.subjectName}${s.taskTitle ? `: ${s.taskTitle}` : ''} (${s.spanMinutes} دقیقه)`}
                                            className="absolute rounded-xl bg-emerald-500/90 text-white px-2 py-1 shadow-sm overflow-hidden text-[11px] font-bold flex flex-col justify-center"
                                        >
                                            <span className="truncate">{s.subjectName}</span>
                                            <span className="text-[11px] text-emerald-100 truncate flex items-center gap-1">
                                                <Clock size={11} aria-hidden="true" />
                                                {formatToPersianDigits(s.spanMinutes)} دقیقه
                                            </span>
                                        </div>
                                    );
                                })}

                                {positionedSessions.length === 0 && (
                                    <div className="p-4 text-center text-xs text-[var(--text-secondary)] leading-relaxed mt-8">
                                        جلسات تمرکز ثبت‌شده در این روز کنار برنامه شما اینجا نمایش داده می‌شوند.
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Touch-First Bottom Action Sheet for Timeline Block (WCAG 2.5.7 compliant) */}
            {actionSheetTask &&
                typeof document !== 'undefined' &&
                createPortal(
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="timeline-action-sheet-title"
                        className="fixed inset-0 z-[50] flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
                        dir="rtl"
                    >
                        <div
                            className="absolute inset-0 bg-black/52"
                            onClick={() => setActionSheetTaskId(null)}
                        />
                        <div
                            ref={actionSheetRef}
                            tabIndex={-1}
                            className="relative w-full sm:max-w-md bg-[var(--surface-elevated)] rounded-t-[28px] sm:rounded-[28px] border border-[var(--border-subtle)] shadow-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] space-y-4 outline-none"
                        >
                            <div className="w-10 h-1 rounded-full bg-outline-variant/60 mx-auto sm:hidden" aria-hidden="true" />
                            <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="text-xs font-semibold text-[var(--text-secondary)]">
                                        {actionSheetTask.subject} · شروع{' '}
                                        <span className="tabular-nums" dir="ltr">
                                            {formatToPersianDigits(actionSheetTask.startTime || '09:00')}
                                        </span>{' '}
                                        ({formatToPersianDigits(actionSheetTask.durationMinutes ?? 60)} دقیقه)
                                    </p>
                                    <h3
                                        id="timeline-action-sheet-title"
                                        className="text-base font-semibold text-on-surface mt-0.5 truncate"
                                    >
                                        {actionSheetTask.topic}
                                    </h3>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setActionSheetTaskId(null)}
                                    aria-label="بستن منوی بلوک"
                                    className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-surface-container text-[var(--text-secondary)] cursor-pointer shrink-0"
                                >
                                    <X size={18} aria-hidden="true" />
                                </button>
                            </div>

                            {/* Duration & Start Time Controls (44px Touch Targets) */}
                            <div className="grid grid-cols-2 gap-2.5">
                                <div className="bg-surface-container-low rounded-2xl p-2.5 border border-[var(--border-subtle)] space-y-1.5">
                                    <span className="text-xs font-bold text-[var(--text-secondary)] block text-center">
                                        مدت زمان ({formatToPersianDigits(actionSheetTask.durationMinutes ?? 60)} دقیقه)
                                    </span>
                                    <div className="grid grid-cols-2 gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() =>
                                                updateTask({
                                                    ...actionSheetTask,
                                                    durationMinutes: Math.max(15, (actionSheetTask.durationMinutes ?? 60) - 15),
                                                })
                                            }
                                            className="min-h-[44px] rounded-xl bg-[var(--surface-elevated)] border border-[var(--border-subtle)] text-xs font-bold text-on-surface flex items-center justify-center gap-1 hover:bg-surface-container cursor-pointer"
                                        >
                                            <Minus size={14} aria-hidden="true" />
                                            ۱۵ دقیقه
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                updateTask({
                                                    ...actionSheetTask,
                                                    durationMinutes: Math.min(480, (actionSheetTask.durationMinutes ?? 60) + 15),
                                                })
                                            }
                                            className="min-h-[44px] rounded-xl bg-[var(--surface-elevated)] border border-[var(--border-subtle)] text-xs font-bold text-primary flex items-center justify-center gap-1 hover:bg-surface-container cursor-pointer"
                                        >
                                            <Plus size={14} aria-hidden="true" />
                                            ۱۵ دقیقه
                                        </button>
                                    </div>
                                </div>

                                <div className="bg-surface-container-low rounded-2xl p-2.5 border border-[var(--border-subtle)] space-y-1.5">
                                    <span className="text-xs font-bold text-[var(--text-secondary)] block text-center">
                                        ساعت شروع (<span dir="ltr">{formatToPersianDigits(actionSheetTask.startTime || '09:00')}</span>)
                                    </span>
                                    <div className="grid grid-cols-2 gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => shiftTaskStartTime(actionSheetTask, -30)}
                                            className="min-h-[44px] rounded-xl bg-[var(--surface-elevated)] border border-[var(--border-subtle)] text-xs font-bold text-on-surface flex items-center justify-center gap-1 hover:bg-surface-container cursor-pointer"
                                        >
                                            −۳۰ دقیقه
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => shiftTaskStartTime(actionSheetTask, 30)}
                                            className="min-h-[44px] rounded-xl bg-[var(--surface-elevated)] border border-[var(--border-subtle)] text-xs font-bold text-primary flex items-center justify-center gap-1 hover:bg-surface-container cursor-pointer"
                                        >
                                            +۳۰ دقیقه
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {/* Primary Action Grid */}
                            <div className="grid grid-cols-2 gap-2.5">
                                {!actionSheetTask.isCompleted && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            startFocusForTask(actionSheetTask);
                                            setActionSheetTaskId(null);
                                        }}
                                        className="min-h-[44px] rounded-xl bg-primary text-on-primary text-xs font-bold flex items-center justify-center gap-1.5 hover:brightness-110 cursor-pointer"
                                    >
                                        <Play size={15} fill="currentColor" aria-hidden="true" />
                                        شروع تمرکز
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => {
                                        toggleTask(actionSheetTask.id);
                                        setActionSheetTaskId(null);
                                    }}
                                    className="min-h-[44px] rounded-xl bg-secondary-fixed/60 text-on-secondary-fixed text-xs font-bold flex items-center justify-center gap-1.5 hover:brightness-95 cursor-pointer"
                                >
                                    <CheckCircle2 size={15} aria-hidden="true" />
                                    {actionSheetTask.isCompleted ? 'برگرداندن به در صف' : 'تکمیل شد'}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        const target = actionSheetTask;
                                        setActionSheetTaskId(null);
                                        onEditTask(target);
                                    }}
                                    className="min-h-[44px] rounded-xl bg-surface-container-low border border-[var(--border-subtle)] text-on-surface text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-surface-container cursor-pointer"
                                >
                                    <Pencil size={15} aria-hidden="true" />
                                    ویرایش کامل
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        updateTask({ ...actionSheetTask, startTime: undefined });
                                        setActionSheetTaskId(null);
                                    }}
                                    className="min-h-[44px] rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/40 text-amber-700 dark:text-amber-300 text-xs font-bold flex items-center justify-center gap-1.5 hover:brightness-95 cursor-pointer"
                                >
                                    <CalendarOff size={15} aria-hidden="true" />
                                    حذف از تایم‌لاین
                                </button>
                                {deleteTask && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const idToDelete = actionSheetTask.id;
                                            setActionSheetTaskId(null);
                                            deleteTask(idToDelete);
                                            haptics.warning();
                                            showToast('تسک حذف شد', 'info');
                                        }}
                                        className="col-span-2 min-h-[44px] rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/40 text-rose-600 dark:text-rose-400 text-xs font-bold flex items-center justify-center gap-1.5 hover:brightness-95 cursor-pointer"
                                    >
                                        <Trash2 size={15} aria-hidden="true" />
                                        حذف کامل تسک
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>,
                    document.body
                )}

            {/* Overlap Cluster Bottom Sheet for Concurrent Tasks on Mobile */}
            {overlapSheetTasks &&
                typeof document !== 'undefined' &&
                createPortal(
                    <div
                        dir="rtl"
                        className="fixed inset-0 z-[100] bg-black/45 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
                        onClick={() => setOverlapSheetTasks(null)}
                    >
                        <div
                            ref={overlapSheetRef}
                            role="dialog"
                            aria-modal="true"
                            aria-label="تسک‌های هم‌زمان"
                            tabIndex={-1}
                            onClick={(e) => e.stopPropagation()}
                            className="w-full sm:max-w-md bg-[var(--surface-elevated)] rounded-t-3xl sm:rounded-3xl border border-[var(--border-subtle)] p-5 shadow-2xl space-y-3 pb-safe max-h-[80dvh] overflow-y-auto outline-none"
                        >
                            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
                                <div className="flex items-center gap-2">
                                    <Layers size={18} className="text-primary" aria-hidden="true" />
                                    <h4 className="font-semibold text-sm text-on-surface">
                                        تسک‌های هم‌زمان ({formatToPersianDigits(overlapSheetTasks.length)})
                                    </h4>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setOverlapSheetTasks(null)}
                                    aria-label="بستن لیست هم‌پوشانی"
                                    className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl hover:bg-surface-container text-[var(--text-secondary)] cursor-pointer"
                                >
                                    <X size={18} aria-hidden="true" />
                                </button>
                            </div>
                            <div className="space-y-2">
                                {overlapSheetTasks.map((ot) => {
                                    const st = getSubjectStyle(ot.subject);
                                    return (
                                        <div
                                            key={ot.id}
                                            className="p-3 rounded-2xl bg-surface-container-low border border-[var(--border-subtle)] flex items-center justify-between gap-2"
                                        >
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setOverlapSheetTasks(null);
                                                    setActionSheetTaskId(ot.id);
                                                }}
                                                className="min-w-0 flex-1 text-start cursor-pointer"
                                            >
                                                <div className="text-xs font-semibold text-on-surface flex items-center gap-1.5 truncate">
                                                    <span>{st.icon}</span>
                                                    <span className="truncate">{ot.topic}</span>
                                                </div>
                                                <div className="text-[11px] text-[var(--text-secondary)] mt-0.5 tabular-nums">
                                                    {ot.subject} · <bdi dir="ltr">{ot.startTime}</bdi> ({formatToPersianDigits(ot.durationMinutes ?? 60)} دقیقه)
                                                </div>
                                            </button>
                                            <div className="flex items-center gap-1 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setOverlapSheetTasks(null);
                                                        onEditTask(ot);
                                                    }}
                                                    aria-label={`ویرایش ${ot.topic}`}
                                                    className="min-w-[36px] min-h-[36px] rounded-xl bg-[var(--surface-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-primary cursor-pointer"
                                                >
                                                    <Pencil size={14} />
                                                </button>
                                                {!ot.isCompleted && (
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setOverlapSheetTasks(null);
                                                            startFocusForTask(ot);
                                                        }}
                                                        aria-label={`شروع تمرکز روی ${ot.topic}`}
                                                        className="min-w-[36px] min-h-[36px] rounded-xl bg-primary text-on-primary flex items-center justify-center cursor-pointer"
                                                    >
                                                        <Play size={14} fill="currentColor" />
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>,
                    document.body
                )}
        </div>
    );
};
