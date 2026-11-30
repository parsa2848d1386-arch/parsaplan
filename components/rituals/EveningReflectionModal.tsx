import React, { useMemo, useState, useEffect } from 'react';
import { useStore } from '../../context/StoreContext';
import { useUI } from '../../context/UIContext';
import { getLogicalDateKey } from '../../utils/streakEngine';
import { getFullShamsiDate, formatToPersianDigits } from '../../utils';
import { MoodType } from '../../types';
import { MoonStar, X, Flame, CheckCircle2, Clock, ArrowRightLeft, Sparkles, Zap, Smile, Coffee, BatteryLow } from 'lucide-react';
import { ModalSheet } from '../ui/ModalSheet';

const MOODS: { id: MoodType; Icon: React.ElementType; label: string; color: string }[] = [
    { id: 'excellent', Icon: Sparkles, label: 'عالی', color: 'text-amber-500' },
    { id: 'high-energy', Icon: Zap, label: 'پرانرژی', color: 'text-emerald-500' },
    { id: 'normal', Icon: Smile, label: 'معمولی', color: 'text-sky-500' },
    { id: 'tired', Icon: Coffee, label: 'خسته', color: 'text-orange-500' },
    { id: 'exhausted', Icon: BatteryLow, label: 'فرسوده', color: 'text-rose-500' },
];

export const EveningReflectionModal: React.FC = () => {
    const {
        tasks,
        sessions,
        settings,
        streakStats,
        moods,
        setMood,
        saveDailyNote,
        getDailyNote,
        shiftIncompleteTasks,
        rebalancePlan,
    } = useStore();
    const { isEveningModalOpen, setEveningModalOpen, showToast } = useUI();

    const cutoffHour = settings.dayCutoffHour ?? 5;
    const todayLogical = useMemo(() => getLogicalDateKey(new Date(), cutoffHour), [cutoffHour]);

    const [note, setNote] = useState('');

    useEffect(() => {
        if (isEveningModalOpen) {
            setNote(getDailyNote(todayLogical) || '');
        }
    }, [isEveningModalOpen, todayLogical, getDailyNote]);

    const stats = useMemo(() => {
        const dayTasks = tasks.filter((t) => t.date === todayLogical);
        const completed = dayTasks.filter((t) => t.isCompleted);
        const pending = dayTasks.filter((t) => !t.isCompleted);
        const todaySeconds = sessions
            .filter((s) => getLogicalDateKey(s.startedAt, cutoffHour) === todayLogical)
            .reduce((sum, s) => sum + s.durationSeconds, 0);

        return {
            total: dayTasks.length,
            completedCount: completed.length,
            pendingCount: pending.length,
            focusMinutes: Math.round(todaySeconds / 60),
        };
    }, [tasks, sessions, todayLogical, cutoffHour]);

    const currentMood = moods[todayLogical];

    const handleSaveAndClose = () => {
        if (note.trim()) {
            saveDailyNote(todayLogical, note.trim());
        }
        showToast('گزارش شبانه ثبت شد', 'success');
        setEveningModalOpen(false);
    };

    return (
        <ModalSheet
            isOpen={isEveningModalOpen}
            onClose={() => setEveningModalOpen(false)}
            title="بازبینی شبانه و جمع‌بندی روز"
            showHeader={false}
            ariaLabelledBy="evening-reflection-title"
            maxWidthClass="max-w-2xl"
            historyKey="evening-reflection"
        >
            <div dir="rtl" className="flex flex-col max-h-[85dvh] sm:max-h-[82dvh]">
                {/* Calm Native Header (Banner Blindness fix) */}
                <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--surface-elevated)] flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 squircle-sm bg-surface-container border border-[var(--border-subtle)] text-[var(--text-primary)] flex items-center justify-center shrink-0">
                            <MoonStar size={20} strokeWidth={1.75} aria-hidden="true" />
                        </div>
                        <div>
                            <h2 id="evening-reflection-title" className="text-base sm:text-lg font-semibold text-[var(--text-primary)]">
                                بازبینی شبانه و جمع‌بندی روز
                            </h2>
                            <p className="text-xs text-[var(--text-secondary)] mt-0.5">{getFullShamsiDate(todayLogical)}</p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => setEveningModalOpen(false)}
                        aria-label="بستن"
                        className="w-10 h-10 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-on-surface hover:bg-surface-container transition-colors cursor-pointer"
                    >
                        <X size={19} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                </div>

                {/* Body */}
                <div className="p-5 overflow-y-auto space-y-5 flex-1">
                    {/* Metrics Row */}
                    <div className="grid grid-cols-3 gap-3">
                        <div className="bg-[var(--bg-surface-1)] rounded-2xl p-3 border border-[var(--border-subtle)] text-center">
                            <CheckCircle2 size={17} strokeWidth={1.75} className="mx-auto text-[var(--color-success)] mb-1" />
                            <div className="text-lg font-semibold text-on-surface tabular-nums">
                                {formatToPersianDigits(stats.completedCount)} / {formatToPersianDigits(stats.total)}
                            </div>
                            <div className="text-[11px] font-medium text-[var(--text-secondary)]">تسک تکمیل‌شده</div>
                        </div>

                        <div className="bg-[var(--bg-surface-1)] rounded-2xl p-3 border border-[var(--border-subtle)] text-center">
                            <Clock size={17} strokeWidth={1.75} className="mx-auto text-primary mb-1" />
                            <div className="text-lg font-semibold text-on-surface tabular-nums">
                                {formatToPersianDigits(stats.focusMinutes)} دقیقه
                            </div>
                            <div className="text-[11px] font-medium text-[var(--text-secondary)]">تمرکز ثبت‌شده</div>
                        </div>

                        <div className="bg-[var(--bg-surface-1)] rounded-2xl p-3 border border-[var(--border-subtle)] text-center">
                            <Flame size={17} strokeWidth={1.75} className="mx-auto text-[var(--color-warning)] mb-1" />
                            <div className="text-lg font-semibold text-on-surface tabular-nums">
                                {formatToPersianDigits(streakStats.currentStreak)} روز
                            </div>
                            <div className="text-[11px] font-medium text-[var(--text-secondary)]">زنجیره مطالعه</div>
                        </div>
                    </div>

                    {/* Mood Check-in */}
                    <div className="bg-surface-container-low rounded-2xl p-4 border border-[var(--border-subtle)]">
                        <p className="text-xs font-semibold text-on-surface mb-3">حس‌وحال پایان روز شما چطور بود؟</p>
                        <div role="group" aria-label="حس‌وحال پایان روز" className="grid grid-cols-5 gap-2">
                            {MOODS.map((m) => {
                                const MoodIcon = m.Icon;
                                const active = currentMood === m.id;
                                return (
                                    <button
                                        key={m.id}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => setMood(todayLogical, m.id)}
                                        className={`py-2.5 min-h-[54px] rounded-xl flex flex-col items-center justify-center gap-1 transition-colors border cursor-pointer ${
                                            active
                                                ? 'bg-primary text-on-primary border-primary shadow-xs'
                                                : 'bg-[var(--surface-elevated)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-primary/40'
                                        }`}
                                    >
                                        <MoodIcon size={17} strokeWidth={1.75} className={active ? 'text-on-primary' : m.color} aria-hidden="true" />
                                        <span className="text-[11px] font-medium">{m.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Daily Note / Retrospective */}
                    <div>
                        <label htmlFor="evening-retrospective-note" className="block text-xs font-semibold text-on-surface mb-2">
                            یادداشت کوتاه بازبینی (نکات مثبت، حواس‌پرتی‌ها، تصمیم برای فردا)
                        </label>
                        <textarea
                            id="evening-retrospective-note"
                            rows={3}
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder="مثلاً: تست زیست فصل ۴ خوب پیش رفت، فردا مرور واکنش‌های شیمی رو اول صبح می‌ذارم..."
                            className="w-full rounded-2xl border border-[var(--border-subtle)] bg-surface-container-low p-3 text-base sm:text-xs text-on-surface outline-none focus:border-primary"
                        />
                    </div>

                    {/* Rollover incomplete */}
                    {stats.pendingCount > 0 && (
                        <div className="bg-amber-500/8 border border-amber-500/25 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                                <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                                    {formatToPersianDigits(stats.pendingCount)} تسک از امروز باقی مانده است
                                </div>
                                <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                                    می‌توانید کارهای معلق را به صورت خودکار به فردا یا روزهای کم‌بار منتقل کنید.
                                </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    type="button"
                                    onClick={() => shiftIncompleteTasks()}
                                    className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                                >
                                    <ArrowRightLeft size={13} strokeWidth={1.75} /> انتقال به فردا
                                </button>
                                <button
                                    type="button"
                                    onClick={() => rebalancePlan()}
                                    className="px-3 py-2 rounded-xl bg-[var(--surface-elevated)] text-on-surface border border-[var(--border-subtle)] text-[11px] font-medium transition-colors cursor-pointer"
                                >
                                    بازچینی هوشمند
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="p-4 border-t border-[var(--border-subtle)] bg-surface-container-low flex justify-end gap-2">
                    <button
                        type="button"
                        onClick={handleSaveAndClose}
                        className="px-6 min-h-[44px] py-2.5 rounded-xl bg-primary text-on-primary text-xs font-semibold shadow-xs hover:opacity-95 transition-opacity cursor-pointer"
                    >
                        ثبت گزارش و پایان روز
                    </button>
                </div>
            </div>
        </ModalSheet>
    );
};
