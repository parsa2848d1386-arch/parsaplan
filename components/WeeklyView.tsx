import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../context/StoreContext';
import { addDays, formatToPersianDigits, getShamsiDate, parseDate, toIsoString } from '../utils';
import { ChevronRight, ChevronLeft, Calendar } from 'lucide-react';

const PERSIAN_WEEKDAYS = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه'] as const;

const WeeklyView = () => {
    const { currentDay, getTasksByDate, getDayDate } = useStore();
    const scrollRef = useRef<HTMLDivElement>(null);
    const [weekOffset, setWeekOffset] = useState(0);

    const todayIso = toIsoString(new Date());
    const activeIso = getDayDate(currentDay) || todayIso;

    useEffect(() => {
        setWeekOffset(0);
    }, [currentDay]);

    // Calculate exact Saturday → Friday Persian calendar week
    const anchorDate = addDays(parseDate(activeIso), weekOffset * 7);
    const daysSinceSaturday = (anchorDate.getDay() + 1) % 7;
    const weekSaturday = addDays(anchorDate, -daysSinceSaturday);

    const weekDays = Array.from({ length: 7 }, (_, i) => {
        const dObj = addDays(weekSaturday, i);
        const dateIso = toIsoString(dObj);
        return {
            index: i,
            weekdayName: PERSIAN_WEEKDAYS[i],
            dateIso,
            dateShamsi: getShamsiDate(dateIso),
            isToday: dateIso === todayIso,
            isSelected: dateIso === activeIso,
        };
    });

    // Center active/today card smoothly inside horizontal scroller
    useEffect(() => {
        if (!scrollRef.current) return;
        const targetId = `day-element-${activeIso}`;
        const el = document.getElementById(targetId);
        if (el) {
            const container = scrollRef.current;
            const scrollLeft = el.offsetLeft - container.offsetWidth / 2 + el.offsetWidth / 2;
            if (typeof container.scrollTo === 'function') {
                container.scrollTo({ left: scrollLeft, behavior: 'smooth' });
            }
        }
    }, [activeIso, weekOffset]);

    return (
        <div className="bg-[var(--surface-elevated)] rounded-[24px] p-5 shadow-xs border border-[var(--border-subtle)] overflow-hidden">
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
                <div className="flex items-center gap-2 text-on-surface">
                    <Calendar size={18} strokeWidth={1.75} className="text-primary" />
                    <div>
                        <h2 className="font-semibold text-sm md:text-base">
                            نمای هفته ({weekDays[0].dateShamsi} تا {weekDays[6].dateShamsi})
                        </h2>
                    </div>
                </div>

                <div className="flex items-center gap-1.5">
                    {weekOffset !== 0 && (
                        <button
                            type="button"
                            onClick={() => setWeekOffset(0)}
                            className="px-3 py-1.5 rounded-xl bg-primary/10 text-primary text-xs font-semibold transition-colors cursor-pointer"
                        >
                            هفته جاری
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setWeekOffset((w) => w - 1)}
                        aria-label="هفته قبل"
                        className="p-2 rounded-xl bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-3)] text-[var(--text-secondary)] hover:text-on-surface transition-colors cursor-pointer"
                    >
                        <ChevronRight size={16} />
                    </button>
                    <button
                        type="button"
                        onClick={() => setWeekOffset((w) => w + 1)}
                        aria-label="هفته بعد"
                        className="p-2 rounded-xl bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-3)] text-[var(--text-secondary)] hover:text-on-surface transition-colors cursor-pointer"
                    >
                        <ChevronLeft size={16} />
                    </button>
                </div>
            </div>

            <div className="flex gap-3 overflow-x-auto pb-4 px-1 custom-scrollbar snap-x snap-mandatory" ref={scrollRef}>
                {weekDays.map((day) => {
                    const tasks = getTasksByDate(day.dateIso);
                    const doneCount = tasks.filter((t) => t.isCompleted).length;

                    return (
                        <div
                            key={day.dateIso}
                            id={`day-element-${day.dateIso}`}
                            className={`min-w-[240px] sm:min-w-[200px] md:min-w-[220px] lg:min-w-0 lg:flex-1 p-3 rounded-2xl border ${
                                day.isToday
                                    ? 'bg-primary/6 border-primary/30'
                                    : day.isSelected
                                      ? 'bg-[var(--bg-surface-2)] border-primary/25'
                                      : 'bg-[var(--bg-surface-2)]/60 border-[var(--border-subtle)]'
                            } flex flex-col gap-2 snap-center transition-colors`}
                        >
                            <div className="flex justify-between items-center border-b border-[var(--border-subtle)] pb-2">
                                <div className="flex items-center gap-1.5">
                                    <span
                                        className={`text-xs font-semibold ${
                                            day.isToday ? 'text-primary' : 'text-on-surface'
                                        }`}
                                    >
                                        {day.weekdayName}
                                    </span>
                                    {day.isToday && (
                                        <span className="text-[11px] text-primary font-medium">
                                            · امروز
                                        </span>
                                    )}
                                </div>
                                <span className="text-[11px] font-medium text-[var(--text-tertiary)] tabular-nums">{day.dateShamsi}</span>
                            </div>

                            <div className="flex-1 space-y-1.5 min-h-[140px] max-h-[200px] overflow-y-auto custom-scrollbar pe-1">
                                {tasks.length > 0 ? (
                                    tasks.map((t) => (
                                        <div
                                            key={t.id}
                                            className="bg-white dark:bg-gray-700/50 p-2 rounded-xl border border-gray-100 dark:border-gray-600/50 shadow-sm text-[11px] flex items-start gap-2 group hover:border-indigo-200 dark:hover:border-indigo-500/50 transition-colors"
                                        >
                                            <div
                                                className={`w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0 ${
                                                    t.isCompleted ? 'bg-green-500' : 'bg-gray-300'
                                                }`}
                                            />
                                            <div className="min-w-0">
                                                <span className="font-bold block truncate text-gray-800 dark:text-gray-200 mb-0.5">
                                                    {t.subject}
                                                </span>
                                                <p className="text-[var(--text-secondary)] truncate leading-relaxed">{t.topic}</p>
                                            </div>
                                        </div>
                                    ))
                                ) : (
                                    <div className="h-full flex flex-col items-center justify-center text-[var(--text-tertiary)] gap-2 py-8">
                                        <div className="w-8 h-8 rounded-full bg-surface-container-low dark:bg-slate-800 flex items-center justify-center">
                                            <Calendar size={14} aria-hidden="true" />
                                        </div>
                                        <span className="text-xs font-medium">بدون برنامه</span>
                                    </div>
                                )}
                            </div>

                            <div className="pt-2 text-center flex justify-between items-center text-xs text-[var(--text-secondary)] font-bold border-t border-[var(--border-subtle)] tabular-nums">
                                <span>پیشرفت:</span>
                                <span
                                    className={
                                        doneCount === tasks.length && tasks.length > 0
                                            ? 'text-emerald-600 dark:text-emerald-400'
                                            : ''
                                    }
                                >
                                    {formatToPersianDigits(doneCount)} / {formatToPersianDigits(tasks.length)}
                                </span>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default WeeklyView;
