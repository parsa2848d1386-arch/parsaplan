import React from 'react';
import { m } from 'framer-motion';
import { Calendar, ChevronRight, ChevronLeft } from 'lucide-react';
import { formatToPersianDigits } from '../../utils';

export interface WeekDayItem {
    iso: string;
    weekday: string;
    shortWeekday: string;
    shamsiDayNum: string;
    done: number;
    total: number;
    isToday: boolean;
    isSelected: boolean;
    isCompleted: boolean;
    pct: number;
}

interface WeekCalendarStripProps {
    weekDays: WeekDayItem[];
    prefersReducedMotion: boolean | null;
    onPrevWeek: () => void;
    onToday: () => void;
    onNextWeek: () => void;
    onSelectDate: (iso: string) => void;
}

const TAP_SCALE = { scale: 0.96 };
const FILL_TRANSITION = { duration: 0.35, ease: [0.22, 1, 0.36, 1] as const };
const NO_TRANSITION = { duration: 0 };

/**
 * Isolated 7-day Persian week calendar strip with clean single-tone fill progress.
 */
export const WeekCalendarStrip: React.FC<WeekCalendarStripProps> = React.memo(
    ({ weekDays, prefersReducedMotion, onPrevWeek, onToday, onNextWeek, onSelectDate }) => {
        return (
            <section className="bento-card-interactive bg-[var(--bg-surface-1)] p-4 sm:p-5 rounded-2xl border border-[var(--border-subtle)]">
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-[var(--border-subtle)] gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                        <Calendar size={17} strokeWidth={1.5} className="text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                        <h2 className="text-sm sm:text-base font-semibold text-[var(--text-primary)] truncate">
                            تقویم هفته جاری
                        </h2>
                    </div>

                    <div className="flex items-center gap-0.5 bg-[var(--bg-surface-2)] p-0.5 rounded-xl border border-[var(--border-subtle)] shrink-0">
                        <button
                            type="button"
                            aria-label="هفته قبل"
                            onClick={onPrevWeek}
                            className="touch-target p-1.5 rounded-lg hover:bg-[var(--bg-surface-1)] text-[var(--text-secondary)] transition-colors cursor-pointer"
                        >
                            <ChevronRight size={16} strokeWidth={1.5} />
                        </button>
                        <button
                            type="button"
                            onClick={onToday}
                            className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/10 rounded-lg transition-colors cursor-pointer"
                        >
                            امروز
                        </button>
                        <button
                            type="button"
                            aria-label="هفته بعد"
                            onClick={onNextWeek}
                            className="touch-target p-1.5 rounded-lg hover:bg-[var(--bg-surface-1)] text-[var(--text-secondary)] transition-colors cursor-pointer"
                        >
                            <ChevronLeft size={16} strokeWidth={1.5} />
                        </button>
                    </div>
                </div>

                {/* 7 Days Strip */}
                <div className="grid grid-cols-7 gap-1.5 sm:gap-2 py-0.5">
                    {weekDays.map((d) => (
                        <m.button
                            key={d.iso}
                            type="button"
                            whileTap={prefersReducedMotion ? undefined : TAP_SCALE}
                            onClick={() => onSelectDate(d.iso)}
                            aria-label={`${d.weekday} ${d.shamsiDayNum} — ${formatToPersianDigits(d.done)} از ${formatToPersianDigits(d.total)} کار`}
                            className={`relative overflow-hidden flex flex-col items-center justify-between w-full min-w-0 p-1.5 sm:p-2.5 rounded-xl border transition-colors duration-150 min-h-[68px] sm:min-h-[82px] cursor-pointer ${
                                d.isSelected
                                    ? 'border-primary ring-1 ring-primary/30 bg-[var(--bg-surface-1)]'
                                    : d.isToday
                                        ? 'border-primary/45 bg-[var(--bg-surface-2)]/60'
                                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface-1)] hover:border-[var(--border-strong)]'
                            }`}
                        >
                            {/* Clean Single-Tone Fill Progress */}
                            <m.div
                                initial={prefersReducedMotion ? false : { height: '0%' }}
                                animate={{ height: `${d.pct}%` }}
                                transition={prefersReducedMotion ? NO_TRANSITION : FILL_TRANSITION}
                                className={`absolute inset-x-0 bottom-0 pointer-events-none ${
                                    d.isCompleted
                                        ? 'bg-[var(--md-secondary)]/18'
                                        : 'bg-primary/14'
                                }`}
                            >
                                {d.pct > 0 && (
                                    <div
                                        className={`absolute top-0 inset-x-0 h-[1.5px] ${
                                            d.isCompleted ? 'bg-[var(--md-secondary)]/70' : 'bg-primary/60'
                                        }`}
                                    />
                                )}
                            </m.div>

                            {/* Date Number */}
                            <div className="relative z-10 flex-1 flex items-center justify-center">
                                <span
                                    title={d.weekday}
                                    className={`text-base sm:text-lg font-semibold tabular-nums ${
                                        d.isSelected ? 'text-primary' : 'text-[var(--text-primary)]'
                                    }`}
                                >
                                    {d.shamsiDayNum}
                                </span>
                            </div>

                            {/* Bottom Task Count Metric */}
                            <div className="relative z-10 w-full flex items-center justify-center text-[11px] pt-1 border-t border-[var(--border-subtle)]">
                                <span className="text-[var(--text-secondary)] font-medium tabular-nums">
                                    {formatToPersianDigits(d.done)}/{formatToPersianDigits(d.total)}
                                </span>
                            </div>
                        </m.button>
                    ))}
                </div>
            </section>
        );
    }
);
WeekCalendarStrip.displayName = 'WeekCalendarStrip';
