import React from 'react';
import { useStore } from '../context/StoreContext';
import { History as HistoryIcon, Calendar, CheckCircle2, Trash2, Clock, ArrowRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { getShamsiDate, formatToPersianDigits } from '../utils';

const History = () => {
    const { archivedPlans, deleteArchivedPlan, userName, askConfirm } = useStore();
    const navigate = useNavigate();

    return (
        <div className="max-w-5xl mx-auto p-4 sm:p-6 md:p-8 max-app-container space-y-6">
            <div className="flex items-center gap-3.5">
                <button
                    type="button"
                    aria-label="بازگشت"
                    onClick={() => navigate(-1)}
                    className="hidden md:inline-flex w-10 h-10 items-center justify-center bg-[var(--bg-surface-1)] rounded-xl hover:border-[var(--border-strong)] transition-colors border border-[var(--border-subtle)] cursor-pointer"
                >
                    <ArrowRight size={18} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
                </button>
                <div>
                    <h1 className="text-xl sm:text-2xl font-semibold text-[var(--text-primary)] flex items-center gap-2">
                        <HistoryIcon className="text-[var(--text-secondary)]" size={20} strokeWidth={1.5} aria-hidden="true" />
                        آرشیو و تاریخچه برنامه‌ها
                    </h1>
                    <p className="text-[var(--text-secondary)] text-xs mt-1">
                        برنامه‌های قبلی {userName || 'شما'} در یک نگاه
                    </p>
                </div>
            </div>

            {archivedPlans.length === 0 ? (
                <div className="bg-[var(--bg-surface-1)] p-10 rounded-2xl border border-dashed border-[var(--border-strong)] text-center space-y-2.5">
                    <HistoryIcon size={40} strokeWidth={1.25} className="mx-auto text-[var(--text-tertiary)] opacity-50" aria-hidden="true" />
                    <p className="text-[var(--text-primary)] font-semibold text-sm">هنوز برنامه‌ای آرشیو نشده است</p>
                    <p className="text-[var(--text-secondary)] text-xs max-w-sm mx-auto leading-relaxed">
                        پس از پایان هر دوره، از بخش تنظیمات برنامه فعلی را آرشیو کنید تا تاریخچه پیشرفت شما ثبت بماند.
                    </p>
                </div>
            ) : (
                <div className="grid gap-4">
                    {archivedPlans.map((plan) => {
                        const pct = plan.totalTasks > 0 ? Math.round((plan.completedTasks / plan.totalTasks) * 100) : 0;
                        return (
                            <div
                                key={plan.id}
                                className="bg-[var(--bg-surface-1)] p-5 rounded-2xl border border-[var(--border-subtle)] hover:border-[var(--border-strong)] transition-colors"
                            >
                                <div className="flex justify-between items-start gap-3 mb-4">
                                    <div className="min-w-0">
                                        <h3 className="font-semibold text-base sm:text-lg text-[var(--text-primary)] mb-1">
                                            {plan.title}
                                        </h3>
                                        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)] tabular-nums">
                                            <span className="flex items-center gap-1">
                                                <Calendar size={13} strokeWidth={1.5} aria-hidden="true" /> {getShamsiDate(plan.startDate)}
                                            </span>
                                            <span>تا</span>
                                            <span className="flex items-center gap-1">
                                                <Calendar size={13} strokeWidth={1.5} aria-hidden="true" /> {getShamsiDate(plan.endDate)}
                                            </span>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        aria-label="حذف برنامه آرشیوشده"
                                        onClick={() => {
                                            askConfirm(
                                                'حذف از تاریخچه',
                                                'آیا مطمئن هستید که این برنامه از تاریخچه حذف شود؟',
                                                () => deleteArchivedPlan(plan.id),
                                                'danger'
                                            );
                                        }}
                                        className="w-9 h-9 flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--md-error)] hover:bg-[var(--bg-surface-2)] rounded-xl transition-colors cursor-pointer shrink-0"
                                    >
                                        <Trash2 size={16} strokeWidth={1.5} />
                                    </button>
                                </div>

                                <div className="grid grid-cols-3 gap-3 mb-4">
                                    <div className="bg-[var(--bg-surface-2)] p-3 rounded-xl flex flex-col items-center justify-center">
                                        <span className="text-xs text-[var(--text-secondary)] mb-1">کل تسک‌ها</span>
                                        <span className="text-lg font-semibold text-[var(--text-primary)] tabular-nums">
                                            {formatToPersianDigits(plan.totalTasks)}
                                        </span>
                                    </div>
                                    <div className="bg-[var(--bg-surface-2)] p-3 rounded-xl flex flex-col items-center justify-center">
                                        <span className="text-xs text-[var(--text-secondary)] mb-1">انجام شده</span>
                                        <span className="text-lg font-semibold text-[var(--md-secondary)] tabular-nums">
                                            {formatToPersianDigits(plan.completedTasks)}
                                            <span className="text-xs font-normal text-[var(--text-tertiary)] ms-1">
                                                ({formatToPersianDigits(pct)}٪)
                                            </span>
                                        </span>
                                    </div>
                                    <div className="bg-[var(--bg-surface-2)] p-3 rounded-xl flex flex-col items-center justify-center">
                                        <span className="text-xs text-[var(--text-secondary)] mb-1">حوزه</span>
                                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                                            {plan.stream === 'riazi'
                                                ? 'ریاضی'
                                                : plan.stream === 'tajrobi'
                                                  ? 'تجربی'
                                                  : plan.stream === 'ensani'
                                                    ? 'انسانی'
                                                    : 'عمومی'}
                                        </span>
                                    </div>
                                </div>

                                {/* Mini Task Flow */}
                                <div className="space-y-1.5 max-h-44 overflow-y-auto pe-1 custom-scrollbar border-t border-[var(--border-subtle)] pt-3">
                                    {plan.tasks.slice(0, 10).map((task, i) => (
                                        <div
                                            key={task.id || i}
                                            className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)] bg-[var(--bg-surface-2)]/60 px-3 py-2 rounded-lg"
                                        >
                                            <div className="flex items-center gap-2 min-w-0">
                                                {task.isCompleted ? (
                                                    <CheckCircle2 size={14} strokeWidth={1.75} className="text-[var(--md-secondary)] shrink-0" aria-hidden="true" />
                                                ) : (
                                                    <Clock size={14} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
                                                )}
                                                <span className="font-medium text-[var(--text-primary)] shrink-0">{task.subject}</span>
                                                <span className="opacity-50">·</span>
                                                <span className="truncate">{task.topic}</span>
                                            </div>
                                            <span className="text-xs tabular-nums shrink-0">{getShamsiDate(task.date)}</span>
                                        </div>
                                    ))}
                                    {plan.tasks.length > 10 && (
                                        <div className="text-xs text-center text-[var(--text-tertiary)] pt-1 tabular-nums">
                                            + {formatToPersianDigits(plan.tasks.length - 10)} تسک دیگر
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default History;
