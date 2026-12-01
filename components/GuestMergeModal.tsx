import React from 'react';
import { GitMerge, Trash2, UserCheck, CheckSquare, Clock, Layers, FileText, Settings2, CalendarCheck, Loader2, MessageSquare } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { ModalSheet } from './ui/ModalSheet';
import { formatToPersianDigits } from '../utils';

export const GuestMergeModal: React.FC = () => {
    const { pendingGuestMerge, isResolvingGuestMerge, resolveGuestMerge } = useStore();

    if (!pendingGuestMerge) return null;

    const { summary } = pendingGuestMerge;

    const statItems = [
        summary.tasksCount > 0
            ? {
                  key: 'tasks',
                  label: 'تسک و برنامه',
                  value: formatToPersianDigits(summary.tasksCount),
                  icon: CheckSquare,
              }
            : null,
        summary.sessionsCount > 0
            ? {
                  key: 'sessions',
                  label: 'جلسه مطالعه',
                  value: formatToPersianDigits(summary.sessionsCount),
                  icon: Clock,
              }
            : null,
        summary.flashcardsCount > 0
            ? {
                  key: 'flashcards',
                  label: 'فلش‌کارت',
                  value: formatToPersianDigits(summary.flashcardsCount),
                  icon: Layers,
              }
            : null,
        summary.pagesCount > 0
            ? {
                  key: 'pages',
                  label: 'صفحه یادداشت',
                  value: formatToPersianDigits(summary.pagesCount),
                  icon: FileText,
              }
            : null,
        summary.routineCount > 0
            ? {
                  key: 'routine',
                  label: 'تیک روتین',
                  value: formatToPersianDigits(summary.routineCount),
                  icon: CalendarCheck,
              }
            : null,
        (summary.chatsCount ?? 0) > 0
            ? {
                  key: 'chats',
                  label: 'گفتگوی هوشمند',
                  value: formatToPersianDigits(summary.chatsCount ?? 0),
                  icon: MessageSquare,
              }
            : null,
        summary.settingsChanged
            ? {
                  key: 'settings',
                  label: 'تنظیمات کاربری',
                  value: 'ویرایش شده',
                  icon: Settings2,
              }
            : null,
    ].filter((item): item is NonNullable<typeof item> => item !== null);

    return (
        <ModalSheet
            isOpen={Boolean(pendingGuestMerge)}
            onClose={() => {}}
            dismissDisabled={true}
            historyKey="guest-merge-modal"
            maxWidthClass="max-w-lg"
            title="ادغام تغییرات حالت آفلاین"
            subtitle="تغییرات ثبت‌شده پیش از ورود به حساب کاربری"
            footerSlot={
                <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5">
                    <button
                        type="button"
                        disabled={isResolvingGuestMerge}
                        onClick={() => void resolveGuestMerge('discard')}
                        className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-surface-container-low hover:bg-surface-container text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-on-surface transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                        <Trash2 size={16} aria-hidden="true" />
                        <span>صرف‌نظر و حذف داده‌های مهمان</span>
                    </button>
                    <button
                        type="button"
                        disabled={isResolvingGuestMerge}
                        onClick={() => void resolveGuestMerge('merge')}
                        className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-primary text-on-primary hover:brightness-110 transition text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                        {isResolvingGuestMerge ? (
                            <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                        ) : (
                            <GitMerge size={16} aria-hidden="true" />
                        )}
                        <span>{isResolvingGuestMerge ? 'در حال ادغام...' : 'ادغام با حساب من'}</span>
                    </button>
                </div>
            }
        >
            <div className="p-5 space-y-4">
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed">
                    پیش از ورود به حساب، تغییراتی در حالت مهمان/آفلاین روی این دستگاه ثبت کرده‌اید. در صورت ادغام، جدیدترین ویرایش هر فیلد حفظ و با حساب ابری شما همگام‌سازی می‌شود.
                </p>

                {summary.guestUserName && (
                    <div className="p-3.5 rounded-2xl bg-surface-container-low border border-[var(--border-subtle)] space-y-2">
                        <div className="flex items-center gap-2 text-primary text-xs font-semibold">
                            <UserCheck size={15} aria-hidden="true" />
                            <span>تغییر نام نمایشی</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <div className="p-2.5 rounded-xl bg-[var(--surface-elevated)] border border-primary/25">
                                <span className="block text-[11px] text-[var(--text-secondary)] mb-0.5">
                                    نام ویرایش‌شده در حالت آفلاین
                                </span>
                                <span className="font-semibold text-on-surface">{summary.guestUserName}</span>
                            </div>
                            {summary.cloudUserName && (
                                <div className="p-2.5 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border-subtle)]">
                                    <span className="block text-[11px] text-[var(--text-secondary)] mb-0.5">
                                        نام فعلی حساب کاربری
                                    </span>
                                    <span className="font-medium text-[var(--text-secondary)]">
                                        {summary.cloudUserName}
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {statItems.length > 0 && (
                    <div className="grid grid-cols-2 gap-2.5">
                        {statItems.map((item) => (
                            <div
                                key={item.key}
                                className="p-3 rounded-xl bg-surface-container-low border border-[var(--border-subtle)] flex items-center gap-2.5"
                            >
                                <div className="w-8 h-8 rounded-lg bg-primary/12 text-primary flex items-center justify-center shrink-0">
                                    <item.icon size={16} aria-hidden="true" />
                                </div>
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold text-on-surface tabular-nums truncate">
                                        {item.value}
                                    </div>
                                    <div className="text-[11px] text-[var(--text-secondary)] truncate">{item.label}</div>
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                <p className="text-[11px] text-[var(--text-tertiary)] leading-relaxed">
                    تنظیمات ظاهری تم روی همین دستگاه باقی می‌ماند و بین دستگاه‌ها بازنویسی نمی‌شود.
                </p>
            </div>
        </ModalSheet>
    );
};

export default GuestMergeModal;
