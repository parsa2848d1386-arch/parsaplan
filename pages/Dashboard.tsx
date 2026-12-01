import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { useStore } from '../context/StoreContext';
import {
    Plus, Clock, Zap, TrendingUp, CheckCircle2, Flame,
    Play, ChevronRight, ChevronLeft, GitCompare,
    Sparkles, Calendar, Users, AlertCircle, Headphones
} from 'lucide-react';
import { useOptionalFocus } from '../context/FocusContext';
import { getShamsiDate, toIsoString, addDays, parseDate, formatToPersianDigits } from '../utils';
import { getLogicalDateKey } from '../utils/streakEngine';
import { TaskCard } from '../components/TaskCard';
import TaskModal from '../components/TaskModal';
import { SubjectTask, isSpecializedSubject, MoodType } from '../types';
import { WelcomeBanner } from '../components/WelcomeBanner';
import { WeekCalendarStrip } from '../components/dashboard/WeekCalendarStrip';
import { haptics } from '../utils/haptics';
import {
    STAGGER_CONTAINER_VARIANTS,
    STAGGER_ITEM_VARIANTS,
} from '../utils/motionPresets';
import { PeakEndCheckmark } from '../components/ui/MotionPrimitives';

/* ===== 5 Custom Vector SVG Icons for Today's Mood (No Text Emojis) ===== */
const IconMoodExcellent: React.FC<{ className?: string }> = ({ className = "w-6 h-6" }) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="4" fill="currentColor" fillOpacity="0.2" />
        <path d="M12 2v2.5" />
        <path d="M12 19.5V22" />
        <path d="m4.93 4.93 1.77 1.77" />
        <path d="m17.3 17.3 1.77 1.77" />
        <path d="M2 12h2.5" />
        <path d="M19.5 12H22" />
        <path d="m6.7 17.3-1.77 1.77" />
        <path d="m19.07 4.93-1.77 1.77" />
        <circle cx="12" cy="12" r="7" strokeDasharray="2 3" opacity="0.6" />
    </svg>
);

const IconMoodHighEnergy: React.FC<{ className?: string }> = ({ className = "w-6 h-6" }) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" fill="currentColor" fillOpacity="0.25" />
        <path d="m16 4 3 3" opacity="0.7" />
        <path d="m5 17 3 3" opacity="0.7" />
    </svg>
);

const IconMoodNormal: React.FC<{ className?: string }> = ({ className = "w-6 h-6" }) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        <line x1="8" y1="12" x2="16" y2="12" strokeWidth="2.5" />
        <circle cx="12" cy="12" r="1.5" fill="currentColor" />
        <circle cx="8" cy="9" r="1" fill="currentColor" />
        <circle cx="16" cy="9" r="1" fill="currentColor" />
    </svg>
);

const IconMoodTired: React.FC<{ className?: string }> = ({ className = "w-6 h-6" }) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect width="16" height="10" x="2" y="7" rx="2" />
        <line x1="22" x2="22" y1="11" y2="13" strokeWidth="2.5" />
        <path d="M6 11v2" strokeWidth="2.5" stroke="currentColor" />
        <path d="M12 4l-2 3" opacity="0.7" />
        <path d="M16 4l-1 2" opacity="0.7" />
    </svg>
);

const IconMoodExhausted: React.FC<{ className?: string }> = ({ className = "w-6 h-6" }) => (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect width="16" height="10" x="2" y="7" rx="2" />
        <line x1="22" x2="22" y1="11" y2="13" strokeWidth="2.5" />
        <path d="M10 10.5v3" stroke="currentColor" strokeWidth="2" />
        <circle cx="10" cy="15" r="0.75" fill="currentColor" />
        <path d="m14 3-2 3" opacity="0.7" />
    </svg>
);

const MOOD_LEVELS = [
    {
        id: 'excellent' as MoodType,
        label: 'عالی',
        subLabel: 'انرژی ۱۰۰٪',
        Icon: IconMoodExcellent,
        themeActive: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/50 ring-2 ring-amber-500/30 shadow-sm',
        themeDefault: 'bg-surface-container-low dark:bg-slate-800 text-[var(--text-secondary)] hover:bg-amber-500/10 hover:text-amber-500 border-outline-variant/20',
        iconColor: 'text-amber-500',
    },
    {
        id: 'high-energy' as MoodType,
        label: 'خوب/پرانرژی',
        subLabel: 'جریان غرقه‌گی',
        Icon: IconMoodHighEnergy,
        themeActive: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/50 ring-2 ring-emerald-500/30 shadow-sm',
        themeDefault: 'bg-surface-container-low dark:bg-slate-800 text-[var(--text-secondary)] hover:bg-emerald-500/10 hover:text-emerald-500 border-outline-variant/20',
        iconColor: 'text-emerald-500',
    },
    {
        id: 'normal' as MoodType,
        label: 'معمولی',
        subLabel: 'ریتم متعادل',
        Icon: IconMoodNormal,
        themeActive: 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/50 ring-2 ring-sky-500/30 shadow-sm',
        themeDefault: 'bg-surface-container-low dark:bg-slate-800 text-[var(--text-secondary)] hover:bg-sky-500/10 hover:text-sky-500 border-outline-variant/20',
        iconColor: 'text-sky-500',
    },
    {
        id: 'tired' as MoodType,
        label: 'خسته/کم‌انرژی',
        subLabel: 'نیاز به استراحت',
        Icon: IconMoodTired,
        themeActive: 'bg-orange-500/15 text-orange-600 dark:text-orange-400 border-orange-500/50 ring-2 ring-orange-500/30 shadow-sm',
        themeDefault: 'bg-surface-container-low dark:bg-slate-800 text-[var(--text-secondary)] hover:bg-orange-500/10 hover:text-orange-500 border-outline-variant/20',
        iconColor: 'text-orange-500',
    },
    {
        id: 'exhausted' as MoodType,
        label: 'فرسوده/بی‌انرژی',
        subLabel: 'هشدار بازتوانی',
        Icon: IconMoodExhausted,
        themeActive: 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/50 ring-2 ring-rose-500/30 shadow-sm',
        themeDefault: 'bg-surface-container-low dark:bg-slate-800 text-[var(--text-secondary)] hover:bg-rose-500/10 hover:text-rose-500 border-outline-variant/20',
        iconColor: 'text-rose-500',
    },
] as const;

const PERSIAN_WEEKDAYS = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه'] as const;
const PERSIAN_SHORT_WEEKDAYS = ['ش', '۱ش', '۲ش', '۳ش', '۴ش', '۵ش', 'ج'] as const;

export const Dashboard: React.FC = () => {
    const navigate = useNavigate();
    const prefersReducedMotion = useReducedMotion();
    const {
        userName, currentDay, getTasksByDate, getDayDate,
        tasks: allTasks, setIsTimerOpen,
        toggleTask, updateTask, deleteTask, moveTaskToDate, viewMode,
        isNewUser, setIsNewUser, addTask, rebalancePlan,
        settings,
        streakStats, studyMinutesByDate, moods, setMood,
        isDemoActive, dismissDemoMode
    } = useStore();
    const focusCtx = useOptionalFocus();
    const isFocusRunning = focusCtx?.status === 'running';
    const isFocusPaused = focusCtx?.status === 'paused';

    const [selectedDateOverride, setSelectedDateOverride] = useState<string | null>(null);
    const [weekOffset, setWeekOffset] = useState<number>(0);

    useEffect(() => {
        setSelectedDateOverride(null);
    }, [currentDay]);

    const activeDateIso = selectedDateOverride || getDayDate(currentDay);
    const dailyTasks = useMemo(() => getTasksByDate(activeDateIso), [getTasksByDate, activeDateIso]);

    const cutoffHour = settings?.dayCutoffHour ?? 5;
    const todayLogicalKey = getLogicalDateKey(new Date(), cutoffHour);
    const todayIso = toIsoString(new Date());

    const currentStream = settings?.stream || 'life';
    const isAcademicStream = currentStream === 'riazi' || currentStream === 'tajrobi' || currentStream === 'ensani';
    const [onlySpecialized, setOnlySpecialized] = useState(false);
    const [selectedFilterSubject, setSelectedFilterSubject] = useState<string | null>(null);

    // Modal State
    const [editingTask, setEditingTask] = useState<SubjectTask | null>(null);
    const [isModalOpen, setIsModalOpen] = useState(false);

    const openNewTaskModal = () => {
        setEditingTask(null);
        setIsModalOpen(true);
    };

    // 7-day Persian week ribbon (Sat -> Fri) with Liquid Fill & Week Navigation
    const weekDays = useMemo(() => {
        const baseDate = parseDate(todayIso);
        const daysSinceSaturday = (baseDate.getDay() + 1) % 7;
        const weekSaturday = addDays(baseDate, -daysSinceSaturday + (weekOffset * 7));

        return Array.from({ length: 7 }, (_, i) => {
            const dObj = addDays(weekSaturday, i);
            const iso = toIsoString(dObj);
            const tasks = getTasksByDate(iso);
            const done = tasks.filter((t) => t.isCompleted).length;
            const total = tasks.length;
            const isToday = iso === todayIso;
            const isSelected = iso === activeDateIso;
            const shamsiStr = getShamsiDate(iso);
            const shamsiDayNum = shamsiStr.split(' ')[0] || '';

            return {
                iso,
                weekday: PERSIAN_WEEKDAYS[i],
                shortWeekday: PERSIAN_SHORT_WEEKDAYS[i],
                shamsiDayNum: formatToPersianDigits(shamsiDayNum),
                done,
                total,
                isToday,
                isSelected,
                isCompleted: total > 0 && done === total,
                pct: total > 0 ? Math.round((done / total) * 100) : 0
            };
        });
    }, [todayIso, weekOffset, getTasksByDate, activeDateIso]);

    const filteredDailyTasks = useMemo(() => dailyTasks.filter(task => {
        if (onlySpecialized && isAcademicStream) {
            const isSpecialized = isSpecializedSubject(currentStream, task.subject);
            if (!isSpecialized) return false;
        }
        if (selectedFilterSubject && task.subject !== selectedFilterSubject) {
            return false;
        }
        return true;
    }), [dailyTasks, onlySpecialized, isAcademicStream, currentStream, selectedFilterSubject]);

    const dailySubjects = useMemo(() => Array.from(new Set(dailyTasks.map(t => t.subject))), [dailyTasks]);
    const completedDailyTasks = useMemo(() => dailyTasks.filter(t => t.isCompleted).length, [dailyTasks]);
    const dailyPct = dailyTasks.length > 0 ? Math.round((completedDailyTasks / dailyTasks.length) * 100) : 0;

    // Study minutes today (strictly computed from logged sessions/minutes; no fake 68% fallback)
    const studyMinsToday =
        studyMinutesByDate?.[activeDateIso] ??
        (activeDateIso === todayIso ? studyMinutesByDate?.[todayLogicalKey] : undefined) ??
        dailyTasks
            .filter(t => t.isCompleted)
            .reduce((sum, t) => sum + (t.actualDuration || 0), 0);
    const studyHoursToday = Math.floor(studyMinsToday / 60);
    const studyRemMinsToday = studyMinsToday % 60;
    const studyHoursDecimal = Math.round((studyMinsToday / 60) * 10) / 10;
    const focusTargetHours = Math.max(1, Math.round(((settings?.dailyCapacityMinutes ?? 360) / 60) * 10) / 10);
    const focusProgressPct = Math.min(100, Math.round((studyMinsToday / (focusTargetHours * 60)) * 100));

    // Scheduled timeblocks for today derived from real tasks with startTime
    const scheduledTimeblocks = useMemo(() => {
        const withTime = dailyTasks
            .filter(t => Boolean(t.startTime))
            .toSorted((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));

        const formatEnd = (start: string, dur: number) => {
            const [hh, mm] = start.split(':').map(Number);
            if (isNaN(hh) || isNaN(mm)) return '';
            const total = (hh * 60 + mm + dur) % (24 * 60);
            return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
        };

        return withTime.slice(0, 3).map((t, idx) => {
            const dur = t.durationMinutes || 60;
            const end = formatEnd(t.startTime!, dur);
            return {
                id: t.id,
                badge: idx === 0 ? 'بلوک جاری' : idx === 1 ? 'بلوک بعدی' : 'بلوک پایانی',
                timeRange: end ? `${t.startTime} - ${end}` : t.startTime!,
                title: `${t.subject}${t.topic ? ` — ${t.topic}` : ''}`,
                subtitle: t.details || `${formatToPersianDigits(dur)} دقیقه تمرکز`,
                isCompleted: t.isCompleted,
            };
        });
    }, [dailyTasks]);

    const overdueTasks = useMemo(
        () => allTasks.filter(t => t.date < todayIso && !t.isCompleted && t.date !== activeDateIso),
        [allTasks, todayIso, activeDateIso]
    );

    const activeBlock = useMemo(
        () => scheduledTimeblocks.find(b => !b.isCompleted) || scheduledTimeblocks[0] || null,
        [scheduledTimeblocks]
    );

    const remainingTaskMinutes = useMemo(
        () =>
            dailyTasks
                .filter(t => !t.isCompleted)
                .reduce((sum, t) => sum + (typeof t.durationMinutes === 'number' && t.durationMinutes > 0 ? t.durationMinutes : 30), 0),
        [dailyTasks]
    );
    const remainingHours = Math.floor(remainingTaskMinutes / 60);
    const remainingRemMinutes = remainingTaskMinutes % 60;
    const remainingWorkloadLabel =
        remainingTaskMinutes <= 0
            ? ''
            : remainingHours > 0 && remainingRemMinutes > 0
              ? `${formatToPersianDigits(remainingHours)} ساعت و ${formatToPersianDigits(remainingRemMinutes)} دقیقه`
              : remainingHours > 0
                ? `${formatToPersianDigits(remainingHours)} ساعت`
                : `${formatToPersianDigits(remainingRemMinutes)} دقیقه`;

    const handleEdit = useCallback((e: React.MouseEvent, task: SubjectTask) => {
        e.stopPropagation();
        setEditingTask(task);
        setIsModalOpen(true);
    }, []);

    const handleDelete = useCallback((e: React.MouseEvent, id: string) => {
        e.stopPropagation();
        deleteTask(id);
    }, [deleteTask]);

    const handleSaveTask = (taskData: Partial<SubjectTask>) => {
        if (editingTask) {
            updateTask({ ...editingTask, ...taskData } as SubjectTask);
        } else {
            addTask({
                id: crypto.randomUUID(),
                dayId: currentDay,
                date: activeDateIso,
                subject: 'عمومی',
                topic: 'تسک جدید',
                status: 'todo',
                isCompleted: false,
                priority: 'medium',
                durationMinutes: 30,
                ...taskData
            } as SubjectTask);
        }
        setIsModalOpen(false);
        setEditingTask(null);
    };

    const handleMoveToToday = useCallback((taskId: string) => moveTaskToDate(taskId, todayIso), [moveTaskToDate, todayIso]);

    const streakCount = streakStats?.currentStreak ?? 0;

    return (
        <div className="flex flex-col w-full">
            {/* ===== 1. Calm Graphite Header + Primary KPIs ===== */}
            <section
                aria-label="خلاصه وضعیت امروز"
                className="dashboard-hero-section relative -mt-[calc(4.25rem+env(safe-area-inset-top,0px))] md:-mt-16 pt-[calc(4.5rem+env(safe-area-inset-top,0px))] md:pt-20 pb-5 sm:pb-6 px-4 sm:px-6 lg:px-8 bg-[var(--bg-surface-1)] border-b border-[var(--border-subtle)] text-[var(--text-primary)] rounded-b-[2rem] sm:rounded-b-[2.5rem] overflow-hidden shadow-xs"
            >
                <div className="max-app-container w-full mx-auto flex flex-col gap-3.5 sm:gap-4">
                    {/* Title Row & New Task CTA (Desktop + Mobile unified below floating capsules) */}
                    <div className="flex items-center justify-between gap-3">
                        <div className="hidden md:flex items-baseline gap-3 min-w-0">
                            <h1 className="text-2xl font-semibold text-[var(--text-primary)] leading-tight truncate">
                                برنامه امروز
                            </h1>
                            <span className="text-sm text-[var(--text-secondary)] tabular-nums shrink-0">
                                {getShamsiDate(activeDateIso)} · هدف {formatToPersianDigits(focusTargetHours)} ساعت
                            </span>
                        </div>

                        <div className="flex md:hidden flex-col min-w-0">
                            <h1 className="text-base font-semibold text-[var(--text-primary)] leading-tight truncate">
                                برنامه امروز
                            </h1>
                            <span className="text-xs font-normal text-[var(--text-secondary)] mt-0.5 tabular-nums truncate">
                                {getShamsiDate(activeDateIso)} · هدف {formatToPersianDigits(focusTargetHours)} ساعت
                            </span>
                        </div>

                        <motion.button
                            type="button"
                            onClick={openNewTaskModal}
                            whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                            className="touch-target flex items-center justify-center gap-1.5 bg-primary text-on-primary px-4 py-2 rounded-xl hover:opacity-95 transition-opacity font-medium text-xs cursor-pointer min-h-[40px] whitespace-nowrap shrink-0"
                        >
                            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
                            <span>تسک جدید</span>
                        </motion.button>
                    </div>

                    {/* Two Clean Graphite KPI Cards */}
                    <div className="grid grid-cols-2 gap-3 sm:gap-4">
                        {/* Card 1: Deep Focus (Opens Timer, shows Active/Next Timeblock + Streak + Live Status CTA) */}
                        <motion.button
                            type="button"
                            onClick={() => {
                                haptics.light();
                                setIsTimerOpen(true);
                            }}
                            whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
                            className={`group relative bg-[var(--bg-surface-2)]/70 hover:border-[var(--border-strong)] text-[var(--text-primary)] rounded-2xl p-3.5 sm:p-4 border text-start flex flex-col justify-between gap-2.5 cursor-pointer transition-colors ${
                                isFocusRunning
                                    ? 'border-primary/45 ring-1 ring-primary/15'
                                    : 'border-[var(--border-subtle)]'
                            }`}
                        >
                            <div className="flex items-center justify-between gap-1 w-full min-w-0">
                                <span className="flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs font-medium text-[var(--text-secondary)] min-w-0">
                                    <Clock size={13} strokeWidth={1.6} className="text-[var(--text-tertiary)] shrink-0 sm:w-[14px] sm:h-[14px]" aria-hidden="true" />
                                    <span className="whitespace-nowrap">تمرکز عمیق</span>
                                    {streakCount > 0 && (
                                        <span className="hidden sm:inline-flex items-center gap-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400 tabular-nums shrink-0">
                                            <span aria-hidden="true" className="text-[var(--border-strong)] mx-0.5">·</span>
                                            <Flame size={11} strokeWidth={1.75} aria-hidden="true" />
                                            {formatToPersianDigits(streakCount)} روز
                                        </span>
                                    )}
                                </span>
                                {isFocusRunning ? (
                                    <span className="inline-flex items-center gap-1 px-1.5 sm:px-2 py-0.5 rounded-lg bg-primary text-on-primary text-[10px] sm:text-[11px] font-semibold shrink-0">
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse" aria-hidden="true" />
                                        <span className="sm:hidden">فعال</span>
                                        <span className="hidden sm:inline">در حال اجرا</span>
                                    </span>
                                ) : isFocusPaused ? (
                                    <span className="inline-flex items-center gap-1 px-1.5 sm:px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] sm:text-[11px] font-semibold shrink-0">
                                        <Play size={10} fill="currentColor" aria-hidden="true" />
                                        ادامه
                                    </span>
                                ) : (
                                    <span className="inline-flex items-center gap-1 px-1.5 sm:px-2 py-0.5 rounded-lg bg-primary text-on-primary text-[10px] sm:text-[11px] font-semibold group-hover:brightness-110 transition shrink-0">
                                        <Play size={10} fill="currentColor" aria-hidden="true" />
                                        <span>شروع</span>
                                        <span className="hidden sm:inline">تایمر</span>
                                    </span>
                                )}
                            </div>

                            <div className="flex items-center justify-between gap-2 w-full">
                                <div className="flex flex-col min-w-0">
                                    <span className="text-lg sm:text-xl font-semibold text-[var(--text-primary)] tabular-nums leading-tight">
                                        {formatToPersianDigits(studyHoursDecimal)}{' '}
                                        <span className="text-xs font-normal text-[var(--text-tertiary)]">
                                            / {formatToPersianDigits(focusTargetHours)} ساعت
                                        </span>
                                    </span>
                                    <span className="text-[11px] sm:text-xs font-normal text-[var(--text-secondary)] truncate mt-1 tabular-nums">
                                        {isFocusRunning && focusCtx?.selectedSubject
                                            ? `در حال تمرکز: ${focusCtx.selectedSubject}`
                                            : activeBlock
                                              ? `${formatToPersianDigits(activeBlock.timeRange)} · ${activeBlock.title}`
                                              : focusProgressPct >= 100
                                                ? 'هدف امروز کامل شد'
                                                : studyMinsToday > 0
                                                  ? `${formatToPersianDigits(studyHoursToday)} ساعت و ${formatToPersianDigits(studyRemMinsToday)} دقیقه`
                                                  : streakCount > 0
                                                    ? `${formatToPersianDigits(streakCount)} روز تداوم فعال`
                                                    : 'آماده شروع جلسه'}
                                    </span>
                                </div>

                                {/* Crisp SVG Progress Ring */}
                                <div className="relative w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center shrink-0">
                                    <svg className="w-full h-full transform -rotate-90" viewBox="0 0 48 48" aria-hidden="true">
                                        <circle
                                            className="text-[var(--border-strong)] fill-none"
                                            cx="24" cy="24" r="19"
                                            stroke="currentColor"
                                            strokeWidth="3.5"
                                        />
                                        <motion.circle
                                            className="text-primary fill-none"
                                            cx="24" cy="24" r="19"
                                            stroke="currentColor"
                                            strokeDasharray="119.38"
                                            initial={prefersReducedMotion ? false : { strokeDashoffset: 119.38 }}
                                            animate={{ strokeDashoffset: 119.38 - (119.38 * (focusProgressPct / 100)) }}
                                            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
                                            strokeLinecap="round"
                                            strokeWidth="3.5"
                                        />
                                    </svg>
                                    <span className="absolute text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                                        {formatToPersianDigits(focusProgressPct)}٪
                                    </span>
                                </div>
                            </div>
                        </motion.button>

                        {/* Card 2: Today's Tasks Progress (Shows remaining estimated workload + Overdue notice) */}
                        <motion.button
                            type="button"
                            onClick={() => {
                                haptics.light();
                                document.getElementById('today-tasks-hub')?.scrollIntoView({
                                    behavior: prefersReducedMotion ? 'auto' : 'smooth',
                                    block: 'start',
                                });
                            }}
                            whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
                            className="group relative bg-[var(--bg-surface-2)]/70 hover:border-[var(--border-strong)] text-[var(--text-primary)] rounded-2xl p-3.5 sm:p-4 border border-[var(--border-subtle)] text-start flex flex-col justify-between gap-2.5 cursor-pointer transition-colors"
                        >
                            <div className="flex items-center justify-between gap-2 w-full">
                                <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] min-w-0">
                                    <CheckCircle2 size={14} strokeWidth={1.6} className="text-[var(--text-tertiary)] shrink-0" aria-hidden="true" />
                                    <span className="truncate">پیشرفت تسک‌ها</span>
                                </span>
                                <span className="text-xs font-semibold text-[var(--md-secondary)] tabular-nums shrink-0">
                                    {formatToPersianDigits(dailyPct)}٪
                                </span>
                            </div>

                            <div className="flex flex-col gap-2 w-full">
                                <div className="flex items-baseline justify-between gap-2 min-w-0">
                                    <span className="text-lg sm:text-xl font-semibold text-[var(--text-primary)] tabular-nums leading-tight shrink-0">
                                        {formatToPersianDigits(completedDailyTasks)}{' '}
                                        <span className="text-xs font-normal text-[var(--text-tertiary)]">
                                            از {formatToPersianDigits(dailyTasks.length)}
                                        </span>
                                    </span>
                                    <span className="text-[11px] sm:text-xs font-normal text-[var(--text-secondary)] truncate tabular-nums">
                                        {dailyTasks.length > completedDailyTasks
                                            ? `${formatToPersianDigits(dailyTasks.length - completedDailyTasks)} باقی‌مانده`
                                            : dailyTasks.length > 0
                                              ? 'تکمیل شده'
                                              : 'بدون تسک'}
                                    </span>
                                </div>

                                <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums min-w-0">
                                    <span className="text-[var(--text-secondary)] truncate">
                                        {remainingWorkloadLabel
                                            ? `برآورد باقی‌مانده: ${remainingWorkloadLabel}`
                                            : dailyTasks.length > 0
                                              ? 'همه تسک‌های امروز انجام شد'
                                              : 'تسک جدید اضافه کنید'}
                                    </span>
                                    {overdueTasks.length > 0 && (
                                        <span className="inline-flex items-center gap-0.5 text-rose-600 dark:text-rose-400 font-semibold shrink-0">
                                            <AlertCircle size={11} strokeWidth={1.75} aria-hidden="true" />
                                            {formatToPersianDigits(overdueTasks.length)} معوق
                                        </span>
                                    )}
                                </div>

                                <div className="h-1.5 w-full rounded-full bg-[var(--border-subtle)] overflow-hidden">
                                    <motion.div
                                        initial={prefersReducedMotion ? false : { width: 0 }}
                                        animate={{ width: `${dailyPct}%` }}
                                        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
                                        className="h-full rounded-full bg-[var(--md-secondary)]"
                                    />
                                </div>
                            </div>
                        </motion.button>
                    </div>
                </div>
            </section>

            {/* Main Dashboard Body */}
            <div className="p-3 xs:p-4 sm:p-5 md:p-6 lg:p-8 flex flex-col gap-4 sm:gap-6 w-full max-app-container mx-auto">
                {/* Welcome banner for new users */}
                <WelcomeBanner
                    visible={isNewUser}
                    onDismiss={() => setIsNewUser(false)}
                />

                {/* Native Workspace Preview Notice (Calm, non-promotional surface — Banner Blindness fix) */}
                {isDemoActive && (
                    <div className="flex flex-wrap items-center justify-between gap-3 squircle-card px-4 py-2.5 bg-[var(--surface-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]">
                        <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
                            <span className="font-bold text-on-surface shrink-0">پیش‌نمایش نمونه</span>
                            <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                            <span className="font-medium truncate sm:whitespace-normal">
                                با ثبت اولین فعالیت یا جلسه تمرکز، داده‌های واقعی شما جایگزین می‌شوند.
                            </span>
                        </div>
                        {dismissDemoMode && (
                            <button
                                type="button"
                                onClick={dismissDemoMode}
                                className="px-3 min-h-[44px] sm:min-h-[36px] rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface font-bold transition-colors cursor-pointer shrink-0"
                            >
                                بستن پیش‌نمایش
                            </button>
                        )}
                    </div>
                )}

            {/* ===== 2. 7-Day Persian Weekly Calendar with Liquid Fill Effect ===== */}
            <WeekCalendarStrip
                weekDays={weekDays}
                prefersReducedMotion={prefersReducedMotion}
                onPrevWeek={() => setWeekOffset(prev => prev - 1)}
                onToday={() => { setWeekOffset(0); setSelectedDateOverride(todayIso); }}
                onNextWeek={() => setWeekOffset(prev => prev + 1)}
                onSelectDate={setSelectedDateOverride}
            />

            {/* ===== 3. Quiet Streak Strip ===== */}
            <section
                aria-label="تداوم روزانه"
                className="deferred-section bg-[var(--bg-surface-1)] px-4 py-3.5 rounded-2xl border border-[var(--border-subtle)] flex items-center justify-between gap-3"
            >
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-[var(--md-tertiary-container)] flex items-center justify-center text-[var(--md-tertiary)] shrink-0">
                        <Flame size={18} strokeWidth={1.75} aria-hidden="true" />
                    </div>
                    <div className="flex flex-col min-w-0">
                        <div className="flex items-baseline gap-1.5">
                            <span className="text-lg font-semibold text-[var(--text-primary)] tabular-nums">
                                {formatToPersianDigits(streakCount)}
                            </span>
                            <span className="text-xs sm:text-sm font-medium text-[var(--text-secondary)]">روز پیوسته</span>
                        </div>
                        <span className="text-xs text-[var(--text-tertiary)] truncate tabular-nums">
                            {streakCount > 0
                                ? `رکورد: ${formatToPersianDigits(streakStats?.longestStreak ?? streakCount)} روز`
                                : 'با ثبت اولین فعالیت امروز زنجیره شروع می‌شود'}
                        </span>
                    </div>
                </div>
                <TrendingUp size={17} strokeWidth={1.5} className="text-[var(--text-tertiary)] shrink-0" aria-hidden="true" />
            </section>

            {/* ===== 4. Core Layout (8 Cols Main / 4 Cols Side) ===== */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
                {/* Main 8 Columns */}
                <div className="lg:col-span-8 flex flex-col gap-4 sm:gap-6">
                    {/* ===== Today's Tasks Hub ===== */}
                    <div
                        id="today-tasks-hub"
                        className="contain-card bg-[var(--bg-surface-1)] p-4 sm:p-6 rounded-2xl border border-[var(--border-subtle)] flex flex-col gap-4 scroll-mt-20"
                    >
                        {/* Tasks List Header */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
                            <div className="flex items-center gap-2">
                                <CheckCircle2 size={18} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
                                <h3 className="text-base font-semibold text-[var(--text-primary)] tabular-nums">
                                    تسک‌های امروز ({formatToPersianDigits(completedDailyTasks)} از {formatToPersianDigits(dailyTasks.length)})
                                </h3>
                            </div>
                            {isAcademicStream && (
                                <button
                                    type="button"
                                    onClick={() => setOnlySpecialized(!onlySpecialized)}
                                    className={`min-h-[36px] text-xs px-3 py-1 rounded-lg font-medium transition-colors border cursor-pointer ${
                                        onlySpecialized
                                            ? 'bg-primary/10 text-primary border-primary/25'
                                            : 'bg-[var(--bg-surface-2)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
                                    }`}
                                >
                                    {onlySpecialized ? 'فقط دروس تخصصی' : 'همه دروس'}
                                </button>
                            )}
                        </div>

                        {/* Subject Filters */}
                        {dailySubjects.length > 0 && (
                            <div className="flex gap-2 overflow-x-auto py-0.5 no-scrollbar select-none" dir="rtl">
                                <button
                                    type="button"
                                    onClick={() => setSelectedFilterSubject(null)}
                                    className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                                        selectedFilterSubject === null
                                            ? 'bg-primary text-on-primary'
                                            : 'bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                    }`}
                                >
                                    همه حوزه‌ها
                                </button>
                                {dailySubjects.map(sub => (
                                    <button
                                        key={sub}
                                        type="button"
                                        onClick={() => setSelectedFilterSubject(selectedFilterSubject === sub ? null : sub)}
                                        className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                                            selectedFilterSubject === sub
                                                ? 'bg-primary text-on-primary'
                                                : 'bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                        }`}
                                    >
                                        {sub}
                                    </button>
                                ))}
                            </div>
                        )}

                        {/* Completion Summary when all today's tasks are done */}
                        {dailyTasks.length > 0 && completedDailyTasks === dailyTasks.length && (
                            <div className="p-3.5 rounded-xl bg-[var(--md-secondary-container)]/50 border border-[var(--md-secondary)]/20 flex items-center gap-3">
                                <PeakEndCheckmark size={34} className="shrink-0" />
                                <div className="min-w-0">
                                    <p className="text-sm font-semibold text-[var(--text-primary)]">
                                        تمام تسک‌های امروز انجام شد
                                    </p>
                                    <p className="text-xs text-[var(--text-secondary)]">
                                        همه کارهای برنامه‌ریزی‌شده این روز ثبت و تکمیل شده است.
                                    </p>
                                </div>
                            </div>
                        )}

                        {/* Task List */}
                        {filteredDailyTasks.length > 0 ? (
                            <motion.div
                                variants={STAGGER_CONTAINER_VARIANTS}
                                initial={prefersReducedMotion ? false : 'hidden'}
                                animate="visible"
                                className="space-y-2.5"
                            >
                                {filteredDailyTasks.map((task) => (
                                    <motion.div key={task.id} variants={STAGGER_ITEM_VARIANTS}>
                                        <TaskCard
                                            task={task}
                                            viewMode={viewMode}
                                            onToggle={toggleTask}
                                            onEdit={handleEdit}
                                            onDelete={handleDelete}
                                        />
                                    </motion.div>
                                ))}
                            </motion.div>
                        ) : dailyTasks.length > 0 && (selectedFilterSubject || onlySpecialized) ? (
                            <div className="text-center py-8 px-4 bg-[var(--bg-surface-2)]/60 rounded-xl border border-dashed border-[var(--border-strong)] space-y-2.5">
                                <p className="text-sm text-[var(--text-primary)] font-medium">
                                    با فیلتر فعال تسکی وجود ندارد
                                </p>
                                <p className="text-xs text-[var(--text-secondary)]">
                                    {selectedFilterSubject ? `فیلتر حوزه: «${selectedFilterSubject}»` : 'فیلتر دروس تخصصی فعال است'}
                                </p>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSelectedFilterSubject(null);
                                        setOnlySpecialized(false);
                                    }}
                                    className="mt-1 inline-flex items-center justify-center min-h-[40px] px-4 py-2 rounded-xl bg-primary-fixed text-on-primary-fixed text-xs font-medium hover:opacity-90 transition-opacity cursor-pointer"
                                >
                                    پاک کردن فیلتر
                                </button>
                            </div>
                        ) : (
                            <div className="text-center py-10 px-4 bg-[var(--bg-surface-2)]/60 rounded-xl border border-dashed border-[var(--border-strong)] space-y-2">
                                <p className="text-sm text-[var(--text-primary)] font-medium">تسکی برای این روز ثبت نشده است</p>
                                <p className="text-xs text-[var(--text-secondary)]">اولین کار امروز را اضافه کنید یا در تایم‌لاین بچینید.</p>
                                <button
                                    type="button"
                                    onClick={openNewTaskModal}
                                    className="mt-2 inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-medium hover:opacity-95 transition-opacity cursor-pointer"
                                >
                                    <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                                    ایجاد تسک جدید
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Overdue Tasks Section if any */}
                    {overdueTasks.length > 0 && (
                        <div className="deferred-section bg-[var(--bg-surface-1)] p-4 sm:p-5 rounded-2xl border border-[var(--md-error)]/25 flex flex-col gap-3">
                            <div className="flex items-center justify-between gap-2">
                                <h3 className="text-sm font-bold text-error flex items-center gap-1.5">
                                    <AlertCircle size={16} />
                                    تسک‌های به تعویق افتاده ({formatToPersianDigits(overdueTasks.length)})
                                </h3>
                                <button
                                    type="button"
                                    onClick={rebalancePlan}
                                    className="min-h-[40px] sm:min-h-[34px] flex items-center gap-1.5 px-3 py-1 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs font-bold rounded-lg hover:bg-amber-500/20 transition cursor-pointer"
                                >
                                    <GitCompare size={14} />
                                    چینش خودکار برنامه
                                </button>
                            </div>
                            <div className="space-y-2">
                                {overdueTasks.map(task => (
                                    <TaskCard
                                        key={task.id}
                                        task={task}
                                        isOverdue
                                        viewMode={viewMode}
                                        onToggle={toggleTask}
                                        onEdit={handleEdit}
                                        onDelete={handleDelete}
                                        onMoveToToday={handleMoveToToday}
                                    />
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                {/* Side 4 Columns (Live Study Pod & Focus Soundscape) */}
                <div className="lg:col-span-4 flex flex-col gap-4 sm:gap-6">
                    {/* Live Virtual Study Pod */}
                    <div className="deferred-section bg-[var(--bg-surface-1)] p-4 sm:p-5 rounded-2xl border border-[var(--border-subtle)] flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <Users size={17} strokeWidth={1.5} className="text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                    اتاق‌های هم‌مطالعه (<bdi dir="ltr">YPT</bdi>)
                                </h3>
                            </div>
                            <span className="text-xs text-[var(--md-secondary)] font-medium">
                                آماده اتصال
                            </span>
                        </div>

                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                            به اتاق‌های مطالعه آنلاین بپیوندید، تایمر گروهی را همگام کنید و پیشرفت هم‌تیمی‌ها را دنبال کنید.
                        </p>

                        <button
                            type="button"
                            onClick={() => navigate('/leaderboard')}
                            className="touch-target w-full py-2.5 bg-[var(--bg-surface-2)] hover:border-[var(--border-strong)] text-[var(--text-primary)] font-medium text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer border border-[var(--border-subtle)] min-h-[42px]"
                        >
                            <Users size={15} strokeWidth={1.5} aria-hidden="true" />
                            <span>ورود به اتاق‌های مطالعه</span>
                        </button>
                    </div>

                    {/* Ambient Focus Audio Card */}
                    <div className="deferred-section bg-[var(--bg-surface-1)] p-4 sm:p-5 rounded-2xl border border-[var(--border-subtle)] flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <Headphones size={17} strokeWidth={1.5} className="text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                    صداهای محیطی تمرکز
                                </h3>
                            </div>
                            <span className="text-xs text-[var(--text-tertiary)] font-medium">
                                امواج تتا
                            </span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                            نویز قهوه‌ای و صداهای آرام برای حفظ تمرکز در جلسات طولانی مطالعه.
                        </p>
                        <button
                            type="button"
                            onClick={() => setIsTimerOpen(true)}
                            className="touch-target w-full py-2.5 bg-[var(--bg-surface-2)] hover:border-[var(--border-strong)] text-[var(--text-primary)] font-medium text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer border border-[var(--border-subtle)] min-h-[42px]"
                        >
                            <Zap size={15} strokeWidth={1.5} className="text-[var(--text-secondary)]" aria-hidden="true" />
                            <span>باز کردن تایمر و صدا</span>
                        </button>
                    </div>
                </div>
            </div>

            {/* Task Modal for Creating / Editing Tasks */}
            {isModalOpen && (
                <TaskModal
                    isOpen={isModalOpen}
                    onClose={() => { setIsModalOpen(false); setEditingTask(null); }}
                    onSave={handleSaveTask}
                    initialData={editingTask}
                    currentDayId={currentDay}
                    defaultDateStr={activeDateIso}
                />
            )}
            </div>
        </div>
    );
};

export default Dashboard;
