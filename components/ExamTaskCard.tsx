import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { SubjectTask } from '../types';
import { calculateExamPercentage, formatToPersianDigits } from '../utils';
import { useFocus } from '../context/FocusContext';
import {
    ChevronDown,
    ChevronUp,
    Edit2,
    Trash2,
    CheckCircle2,
    Circle,
    Play,
    GraduationCap,
    BarChart2,
} from 'lucide-react';

interface Props {
    task: SubjectTask;
    onEdit: (e: React.MouseEvent, task: SubjectTask) => void;
    onDelete: (e: React.MouseEvent, id: string) => void;
    onToggleComplete: (task: SubjectTask) => void;
}

export const ExamTaskCard: React.FC<Props> = React.memo(({ task, onEdit, onDelete, onToggleComplete }) => {
    const [isExpanded, setIsExpanded] = useState(false);
    const { startFocusForTask } = useFocus();

    const totalQuestions = task.testStats?.total || 0;
    const correctAnswers = task.testStats?.correct || 0;
    const wrongAnswers = task.testStats?.wrong || 0;
    const accuracy = calculateExamPercentage(correctAnswers, wrongAnswers, totalQuestions);

    const isExam = task.studyType === 'exam';

    return (
        <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className={`relative group rounded-2xl p-4 border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] ${task.isCompleted ? 'opacity-80' : ''}`}
        >
            {/* Header */}
            <div className="flex justify-between items-start gap-3 mb-3">
                <div className="flex items-center gap-3 min-w-0">
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggleComplete(task);
                        }}
                        className="p-1 rounded-lg hover:bg-[var(--bg-surface-2)] transition-colors cursor-pointer shrink-0"
                        title={task.isCompleted ? 'علامت‌گذاری به عنوان انجام‌نشده' : 'تکمیل آزمون'}
                    >
                        {task.isCompleted ? (
                            <CheckCircle2 size={20} strokeWidth={1.75} className="text-[var(--md-secondary)]" />
                        ) : (
                            <Circle size={20} strokeWidth={1.5} className="text-[var(--text-tertiary)] hover:text-primary" />
                        )}
                    </button>

                    <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--bg-surface-2)] text-[var(--text-secondary)] shrink-0">
                        {isExam ? (
                            <GraduationCap size={18} strokeWidth={1.5} aria-hidden="true" />
                        ) : (
                            <BarChart2 size={18} strokeWidth={1.5} aria-hidden="true" />
                        )}
                    </div>
                    <div className="min-w-0">
                        <h3 className={`font-semibold text-[var(--text-primary)] text-sm sm:text-base truncate ${task.isCompleted ? 'line-through opacity-60' : ''}`}>
                            {task.details || (isExam ? 'آزمون' : 'تحلیل آزمون')}
                        </h3>
                        <p className="text-xs text-[var(--text-secondary)]">
                            {formatToPersianDigits(task.subTasks?.length || 0)} درس · {task.topic}
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            startFocusForTask(task, isExam ? 'exam' : 'pomodoro');
                        }}
                        className="p-2 hover:bg-[var(--bg-surface-2)] rounded-lg text-[var(--md-secondary)] transition-colors cursor-pointer"
                        title="شروع تایمر آزمون"
                        aria-label="شروع تایمر آزمون"
                    >
                        <Play size={15} strokeWidth={1.75} fill="currentColor" aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onEdit(e, task);
                        }}
                        aria-label="ویرایش آزمون"
                        title="ویرایش آزمون"
                        className="p-2 hover:bg-[var(--bg-surface-2)] rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                        <Edit2 size={15} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onDelete(e, task.id);
                        }}
                        aria-label="حذف آزمون"
                        title="حذف آزمون"
                        className="p-2 hover:bg-[var(--bg-surface-2)] rounded-lg text-[var(--text-tertiary)] hover:text-[var(--md-error)] transition-colors cursor-pointer"
                    >
                        <Trash2 size={15} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                </div>
            </div>

            {/* Stats Summary */}
            <div className="grid grid-cols-3 gap-2 mb-3">
                <div className="bg-[var(--bg-surface-2)] rounded-xl p-2.5 text-center">
                    <span className="block text-[11px] text-[var(--text-secondary)]">زمان</span>
                    <span className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                        {formatToPersianDigits(task.actualDuration || 0)} دقیقه
                    </span>
                </div>
                <div className="bg-[var(--bg-surface-2)] rounded-xl p-2.5 text-center">
                    <span className="block text-[11px] text-[var(--text-secondary)]">تست</span>
                    <span className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                        {formatToPersianDigits(totalQuestions)}
                    </span>
                </div>
                <div className="bg-[var(--bg-surface-2)] rounded-xl p-2.5 text-center">
                    <span className="block text-[11px] text-[var(--text-secondary)]">درصد</span>
                    <span
                        className={`text-sm font-semibold tabular-nums ${
                            accuracy >= 60
                                ? 'text-[var(--md-secondary)]'
                                : accuracy >= 30
                                  ? 'text-[var(--md-tertiary)]'
                                  : 'text-[var(--md-error)]'
                        }`}
                    >
                        {formatToPersianDigits(accuracy)}٪
                    </span>
                </div>
            </div>

            {/* Expandable Details */}
            <div className="overflow-hidden">
                <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => setIsExpanded(!isExpanded)}
                    className="w-full flex items-center justify-center py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors gap-1 cursor-pointer"
                >
                    {isExpanded ? 'بستن جزئیات' : 'مشاهده ریز نمرات'}
                    {isExpanded ? (
                        <ChevronUp size={14} strokeWidth={1.5} aria-hidden="true" />
                    ) : (
                        <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                    )}
                </button>

                {isExpanded && task.subTasks && (
                    <div className="mt-2 space-y-1.5 pt-3 border-t border-[var(--border-subtle)]">
                        {task.subTasks.map((sub) => {
                            const subTotal = sub.testStats?.total || 0;
                            const subCorrect = sub.testStats?.correct || 0;
                            const subWrong = sub.testStats?.wrong || 0;
                            const subAcc = calculateExamPercentage(subCorrect, subWrong, subTotal);

                            return (
                                <div
                                    key={sub.id}
                                    className="flex items-center justify-between bg-[var(--bg-surface-2)] px-3 py-2 rounded-lg text-xs"
                                >
                                    <div className="flex items-center gap-2 min-w-0">
                                        <span className="font-medium text-[var(--text-primary)] truncate">{sub.subject}</span>
                                        {sub.topic && (
                                            <span className="text-[var(--text-tertiary)] truncate">· {sub.topic}</span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-3 shrink-0 tabular-nums">
                                        <span className="text-[var(--text-secondary)]">
                                            {formatToPersianDigits(subCorrect)}/{formatToPersianDigits(subTotal)}
                                        </span>
                                        <span
                                            className={`font-semibold w-10 text-end ${
                                                subAcc >= 60
                                                    ? 'text-[var(--md-secondary)]'
                                                    : subAcc >= 30
                                                      ? 'text-[var(--md-tertiary)]'
                                                      : 'text-[var(--md-error)]'
                                            }`}
                                        >
                                            {formatToPersianDigits(subAcc)}٪
                                        </span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {task.tags && task.tags.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-3 text-[11px] text-[var(--text-tertiary)]">
                    {task.tags.map((tag) => (
                        <span key={tag}>#{tag}</span>
                    ))}
                </div>
            )}
        </motion.div>
    );
});
ExamTaskCard.displayName = 'ExamTaskCard';
