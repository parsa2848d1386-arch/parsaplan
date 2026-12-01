import React, { useMemo } from 'react';
import { useStore } from '../../context/StoreContext';
import { useFocus } from '../../context/FocusContext';
import { useUI } from '../../context/UIContext';
import { getLogicalDateKey } from '../../utils/streakEngine';
import { getFullShamsiDate, formatToPersianDigits } from '../../utils';
import { getSubjectStyle } from '../../types';
import { Sunrise, X, Star, Play, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { ModalSheet } from '../ui/ModalSheet';

export const MorningPlanningModal: React.FC = () => {
    const { tasks, settings, toggleTaskMIT, moveTaskToDate } = useStore();
    const { startFocusForTask } = useFocus();
    const { isMorningModalOpen, setMorningModalOpen, showToast } = useUI();

    const cutoffHour = settings.dayCutoffHour ?? 5;
    const todayLogical = useMemo(() => getLogicalDateKey(new Date(), cutoffHour), [cutoffHour]);
    const dailyCapacity = settings.dailyCapacityMinutes ?? 360;

    const todayTasks = useMemo(
        () => tasks.filter((t) => t.date === todayLogical && !t.isCompleted),
        [tasks, todayLogical]
    );

    const overdueTasks = useMemo(
        () => tasks.filter((t) => t.date < todayLogical && !t.isCompleted).slice(0, 6),
        [tasks, todayLogical]
    );

    const mitCount = useMemo(() => todayTasks.filter((t) => t.isMIT).length, [todayTasks]);

    const totalPlannedMinutes = useMemo(
        () => todayTasks.reduce((sum, t) => sum + (t.durationMinutes ?? 60), 0),
        [todayTasks]
    );

    const capacityRatio = Math.min(100, Math.round((totalPlannedMinutes / Math.max(60, dailyCapacity)) * 100));
    const isOverloaded = totalPlannedMinutes > dailyCapacity;
    const firstMit = todayTasks.find((t) => t.isMIT) || todayTasks[0];

    const handleToggleMit = (taskId: string, currentlyMit?: boolean) => {
        if (!currentlyMit && mitCount >= 3) {
            showToast('حداکثر ۳ اولویت طلایی (MIT) برای هر روز توصیه می‌شود', 'warning');
            return;
        }
        toggleTaskMIT(taskId);
    };

    return (
        <ModalSheet
            isOpen={isMorningModalOpen}
            onClose={() => setMorningModalOpen(false)}
            title="آیین شروع صبح و انتخاب ۳ اولویت طلایی"
            showHeader={false}
            ariaLabelledBy="morning-planning-title"
            maxWidthClass="max-w-2xl"
            historyKey="morning-planning"
        >
            <div dir="rtl" className="flex flex-col max-h-[85dvh] sm:max-h-[82dvh]">
                {/* Calm Native Header (Banner Blindness + Continuity) */}
                <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--surface-elevated)] flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 squircle-sm bg-surface-container border border-[var(--border-subtle)] text-[var(--text-primary)] flex items-center justify-center shrink-0">
                            <Sunrise size={20} strokeWidth={1.75} aria-hidden="true" />
                        </div>
                        <div>
                            <h2 id="morning-planning-title" className="text-base sm:text-lg font-semibold text-[var(--text-primary)]">
                                آیین شروع صبح و انتخاب ۳ اولویت طلایی
                            </h2>
                            <p className="text-xs text-[var(--text-secondary)] mt-0.5">{getFullShamsiDate(todayLogical)}</p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => setMorningModalOpen(false)}
                        aria-label="بستن"
                        className="w-10 h-10 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-on-surface hover:bg-surface-container transition-colors cursor-pointer"
                    >
                        <X size={19} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                </div>

                {/* Body */}
                <div className="p-5 overflow-y-auto space-y-5 flex-1">
                    {/* Capacity gauge */}
                    <div
                        className={`p-4 rounded-2xl border ${
                            isOverloaded
                                ? 'bg-rose-500/8 border-rose-500/30'
                                : 'bg-surface-container-low border-[var(--border-subtle)]'
                        }`}
                    >
                        <div className="flex items-center justify-between text-xs font-semibold mb-2">
                            <span className="flex items-center gap-1.5 text-on-surface">
                                {isOverloaded && <AlertTriangle size={15} strokeWidth={1.75} className="text-rose-500" aria-hidden="true" />}
                                ظرفیت برنامه‌ریزی امروز
                            </span>
                            <span className={`tabular-nums ${isOverloaded ? 'text-rose-600 dark:text-rose-400' : 'text-primary'}`}>
                                {formatToPersianDigits(totalPlannedMinutes)} / {formatToPersianDigits(dailyCapacity)} دقیقه
                            </span>
                        </div>
                        <div
                            role="progressbar"
                            aria-label="ظرفیت برنامه‌ریزی امروز"
                            aria-valuenow={capacityRatio}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            className="h-2 rounded-full bg-surface-container overflow-hidden"
                        >
                            <div
                                className={`h-full w-full origin-right ltr:origin-left transition-transform duration-300 ${isOverloaded ? 'bg-rose-500' : 'bg-primary'}`}
                                style={{ transform: `scaleX(${Math.max(0, Math.min(100, capacityRatio)) / 100})` }}
                            />
                        </div>
                        {isOverloaded && (
                            <p className="text-[11px] text-rose-600 dark:text-rose-300 font-medium mt-2">
                                حجم تسک‌های امروز از ظرفیت هدف روزانه شما بیشتر است؛ ۳ تسک کلیدی را ستاره‌دار کنید و بقیه را در صورت نیاز جابه‌جا کنید.
                            </p>
                        )}
                    </div>

                    {/* Today tasks MIT selection */}
                    <div>
                        <div className="flex items-center justify-between mb-2">
                            <h3 className="text-xs font-semibold text-on-surface tabular-nums">
                                تسک‌های امروز ({formatToPersianDigits(todayTasks.length)}) — انتخاب ستاره MIT ({formatToPersianDigits(mitCount)}/۳)
                            </h3>
                        </div>

                        {todayTasks.length === 0 ? (
                            <div className="text-center py-8 bg-surface-container-low border border-[var(--border-subtle)] rounded-2xl text-xs text-[var(--text-secondary)] font-medium">
                                برای امروز تسک معلقی ثبت نشده است. می‌توانید از بخش تخلیه ذهن یا برنامه دروس اضافه کنید.
                            </div>
                        ) : (
                            <div className="space-y-2">
                                {todayTasks.map((t) => {
                                    const st = getSubjectStyle(t.subject);
                                    return (
                                        <div
                                            key={t.id}
                                            className={`flex items-center justify-between p-3 rounded-2xl border transition-colors ${
                                                t.isMIT
                                                    ? 'bg-amber-500/8 border-amber-500/35'
                                                    : 'bg-[var(--surface-elevated)] border-[var(--border-subtle)]'
                                            }`}
                                        >
                                            <div className="flex items-center gap-2.5 min-w-0">
                                                <span className="text-lg">{st.icon}</span>
                                                <div className="min-w-0">
                                                    <div className="text-xs font-semibold text-on-surface truncate">
                                                        {t.topic}
                                                    </div>
                                                    <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                                                        {t.subject} · {formatToPersianDigits(t.durationMinutes ?? 60)} دقیقه
                                                        {t.startTime ? ` · ساعت ${t.startTime}` : ''}
                                                    </div>
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => handleToggleMit(t.id, t.isMIT)}
                                                aria-pressed={Boolean(t.isMIT)}
                                                aria-label={t.isMIT ? `حذف «${t.topic}» از اولویت طلایی` : `انتخاب «${t.topic}» به عنوان اولویت طلایی`}
                                                className={`p-2 rounded-xl transition-colors cursor-pointer ${
                                                    t.isMIT
                                                        ? 'bg-amber-500 text-white'
                                                        : 'bg-surface-container text-[var(--text-tertiary)] hover:text-amber-500'
                                                }`}
                                                title="انتخاب به عنوان اولویت طلایی"
                                            >
                                                <Star size={16} fill={t.isMIT ? 'currentColor' : 'none'} aria-hidden="true" />
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Overdue quick pull */}
                    {overdueTasks.length > 0 && (
                        <div>
                            <h3 className="text-xs font-semibold text-amber-700 dark:text-amber-400 mb-2">
                                تسک‌های جاافتاده روزهای قبل (برای آوردن به امروز کلیک کنید)
                            </h3>
                            <div className="flex flex-wrap gap-2">
                                {overdueTasks.map((t) => (
                                    <button
                                        key={t.id}
                                        type="button"
                                        onClick={() => {
                                            moveTaskToDate(t.id, todayLogical);
                                            showToast(`«${t.topic}» به امروز منتقل شد.`, 'success');
                                        }}
                                        className="text-[11px] font-medium px-3 py-1.5 rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-200 border border-amber-500/25 hover:bg-amber-500/15 transition-colors cursor-pointer"
                                    >
                                        + {t.subject}: {t.topic}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="p-4 border-t border-[var(--border-subtle)] bg-surface-container-low flex items-center justify-between gap-3">
                    <button
                        type="button"
                        onClick={() => setMorningModalOpen(false)}
                        className="px-4 py-2.5 rounded-xl bg-[var(--surface-elevated)] text-on-surface text-xs font-medium border border-[var(--border-subtle)] flex items-center gap-1.5 cursor-pointer"
                    >
                        <CheckCircle2 size={15} strokeWidth={1.75} /> آماده شروعم
                    </button>

                    {firstMit && (
                        <button
                            type="button"
                            onClick={() => {
                                setMorningModalOpen(false);
                                startFocusForTask(firstMit);
                            }}
                            className="flex-1 sm:flex-none px-5 py-2.5 rounded-xl bg-primary hover:brightness-110 text-on-primary text-xs font-semibold flex items-center justify-center gap-2 shadow-xs transition cursor-pointer"
                        >
                            <Play size={15} fill="currentColor" />
                            شروع تمرکز روی «{firstMit.topic}»
                        </button>
                    )}
                </div>
            </div>
        </ModalSheet>
    );
};
