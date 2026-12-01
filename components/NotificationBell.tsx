import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { Bell, RefreshCw, DownloadCloud, AlertTriangle, CloudOff, GitCompare, X } from 'lucide-react';
import { useUIActions } from '../context/UIContext';
import { useStore, useStoreSyncStatus } from '../context/StoreContext';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useOverlayHistory } from '../hooks/useOverlayHistory';
import { forceUpdatePwa } from '../services/pwaManager';
import { formatToPersianDigits } from '../utils';
import { popoverVariants, SPRING_SNAPPY } from '../utils/motionPresets';
import { haptics } from '../utils/haptics';

interface NotificationBellProps {
    buttonClassName?: string;
    /** When true, expands the trigger button into an inline Dynamic-Island style tab pill when open */
    morphMode?: boolean;
    onOpenChange?: (isOpen: boolean) => void;
    isOpenExternal?: boolean;
    renderTrigger?: boolean;
}

interface NotificationCardItem {
    id: string;
    kind: 'pwa-update' | 'dead-letter' | 'conflict' | 'offline-queue';
    title: string;
    message: string;
    icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
    color: string;
    conflictId?: string;
}

export const NotificationBell: React.FC<NotificationBellProps> = ({
    buttonClassName = '',
    morphMode = false,
    onOpenChange,
    isOpenExternal,
}) => {
    const [isOpenInternal, setIsOpenInternal] = useState(false);
    const isOpen = isOpenExternal !== undefined ? isOpenExternal : isOpenInternal;
    const setIsOpen = (val: boolean | ((prev: boolean) => boolean)) => {
        const next = typeof val === 'function' ? val(isOpen) : val;
        if (isOpenExternal === undefined) {
            setIsOpenInternal(next);
        }
        if (next !== isOpen) onOpenChange?.(next);
    };
    const [hasUpdate, setHasUpdate] = useState(false);
    const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    const [morphAnchor, setMorphAnchor] = useState<{ top: number; left: number } | null>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const portalRef = useRef<HTMLDivElement>(null);
    const prefersReducedMotion = useReducedMotion();
    const { showToast } = useUIActions();
    const syncStatus = useStoreSyncStatus();
    const syncConflicts = Array.isArray(syncStatus?.syncConflicts) ? syncStatus.syncConflicts : [];
    const deadLetterCount = syncStatus?.deadLetterCount ?? 0;
    const syncQueueCount = syncStatus?.syncQueueCount ?? 0;
    const isSyncing = Boolean(syncStatus?.isSyncing);
    const { dismissSyncConflict, clearSyncConflicts, retryDeadLetters } = useStore();

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const onOnline = () => setIsOnline(true);
        const onOffline = () => setIsOnline(false);
        window.addEventListener('online', onOnline);
        window.addEventListener('offline', onOffline);
        return () => {
            window.removeEventListener('online', onOnline);
            window.removeEventListener('offline', onOffline);
        };
    }, []);

    useEffect(() => {
        if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
        navigator.serviceWorker
            .getRegistration()
            .then((reg) => {
                if (reg && reg.waiting) {
                    setHasUpdate(true);
                }
            })
            .catch(() => {});
    }, []);

    const notifications: NotificationCardItem[] = [];

    if (deadLetterCount > 0) {
        notifications.push({
            id: 'sync-dead-letters',
            kind: 'dead-letter',
            title: `${formatToPersianDigits(deadLetterCount)} مورد در همگام‌سازی ابری خطا داشت`,
            message: 'برای ارسال مجدد تغییرات ذخیره‌شده به فضای ابری دکمه زیر را بزنید.',
            icon: AlertTriangle,
            color: 'text-amber-600 dark:text-amber-400 bg-amber-500/12',
        });
    }

    if (!isOnline && syncQueueCount > 0) {
        notifications.push({
            id: 'sync-offline-queue',
            kind: 'offline-queue',
            title: `${formatToPersianDigits(syncQueueCount)} تغییر در صف آفلاین`,
            message: 'تغییرات شما با امنیت روی دستگاه ذخیره شده و به‌محض اتصال اینترنت همگام می‌شود.',
            icon: CloudOff,
            color: 'text-sky-600 dark:text-sky-400 bg-sky-500/12',
        });
    }

    for (const conflict of syncConflicts) {
        notifications.push({
            id: `conflict-${conflict.id}`,
            kind: 'conflict',
            conflictId: conflict.id,
            title: `تعارض همگام‌سازی: ${conflict.label}`,
            message:
                conflict.winner === 'remote'
                    ? 'ویرایش جدیدتر از دستگاه دیگر برای این مورد اعمال شد.'
                    : 'ویرایش جدیدتر همین دستگاه حفظ شد.',
            icon: GitCompare,
            color: 'text-violet-600 dark:text-violet-400 bg-violet-500/12',
        });
    }

    if (hasUpdate) {
        notifications.push({
            id: 'pwa-update',
            kind: 'pwa-update',
            title: 'نسخه جدید آماده نصب است',
            message: 'برای اجرای نسخه جدید، حافظه پنهان پاک و بروزرسانی اعمال می‌شود.',
            icon: DownloadCloud,
            color: 'text-primary bg-primary/10',
        });
    }

    const unreadCount = notifications.length;

    useEffect(() => {
        if (isOpen && morphMode && dropdownRef.current) {
            const capsule = dropdownRef.current.closest('[data-top-left-capsule]') as HTMLElement | null;
            const rect = (capsule || dropdownRef.current).getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                setMorphAnchor({ top: Math.round(rect.top), left: Math.round(rect.left) });
            } else {
                setMorphAnchor(null);
            }
        }
    }, [isOpen, morphMode]);

    useFocusTrap(portalRef, {
        isActive: isOpen && morphMode,
        onEscape: () => setIsOpen(false),
    });

    useOverlayHistory(isOpen && morphMode, () => setIsOpen(false), 'notification-bell');

    useEffect(() => {
        if (!(isOpen && morphMode)) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = prevOverflow;
        };
    }, [isOpen, morphMode]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            const target = event.target as Node;
            if (portalRef.current && portalRef.current.contains(target)) return;
            if (dropdownRef.current && !dropdownRef.current.contains(target)) {
                setIsOpen(false);
            }
        };
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !morphMode) setIsOpen(false);
        };
        if (isOpen) {
            document.addEventListener('mousedown', handleClickOutside);
            document.addEventListener('keydown', handleEscape);
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleEscape);
        };
    }, [isOpen, morphMode]);

    const handleUpdate = async () => {
        haptics.medium();
        setIsOpen(false);
        showToast('در حال پاکسازی کش و نصب آپدیت...', 'info');
        await forceUpdatePwa();
    };

    const handleRetryDeadLetters = async () => {
        haptics.selection();
        await retryDeadLetters();
    };

    const renderNotificationsBody = () => {
        if (notifications.length === 0) {
            return (
                <div className="p-6 text-center flex flex-col items-center justify-center gap-2">
                    <div className="w-10 h-10 rounded-xl bg-[var(--bg-surface-2)] flex items-center justify-center mb-1">
                        <Bell size={18} strokeWidth={1.5} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                    </div>
                    <p className="text-xs font-medium text-[var(--text-secondary)]">اعلان جدیدی نیست</p>
                    <button
                        type="button"
                        onClick={handleUpdate}
                        className="mt-1 min-h-[40px] text-xs text-primary flex items-center gap-1.5 font-medium py-2 px-3 rounded-xl hover:bg-primary/10 transition-colors cursor-pointer"
                    >
                        <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
                        بروزرسانی کش برنامه
                    </button>
                </div>
            );
        }

        return (
            <div className="p-3 space-y-2">
                {syncConflicts.length > 1 && (
                    <div className="flex justify-end">
                        <button
                            type="button"
                            onClick={() => {
                                haptics.selection();
                                clearSyncConflicts();
                            }}
                            className="text-[11px] font-medium text-[var(--text-secondary)] hover:text-primary px-2 py-1 rounded-lg hover:bg-primary/10 transition-colors cursor-pointer"
                        >
                            پاک‌سازی همه تعارض‌ها
                        </button>
                    </div>
                )}

                {notifications.map((n) => (
                    <div key={n.id} className="p-3 bg-[var(--bg-surface-2)] rounded-xl border border-[var(--border-subtle)]">
                        <div className="flex gap-3">
                            <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${n.color}`}>
                                <n.icon size={17} strokeWidth={1.5} aria-hidden="true" />
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="flex items-start justify-between gap-2">
                                    <h4 className="text-xs font-semibold text-[var(--text-primary)] mb-1 leading-relaxed">
                                        {n.title}
                                    </h4>
                                    {n.kind === 'conflict' && n.conflictId && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                haptics.selection();
                                                dismissSyncConflict(n.conflictId!);
                                            }}
                                            aria-label="بستن اعلان تعارض"
                                            className="w-7 h-7 -mt-1 -me-1 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-on-surface hover:bg-surface-container transition-colors cursor-pointer shrink-0"
                                        >
                                            <X size={14} aria-hidden="true" />
                                        </button>
                                    )}
                                </div>
                                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{n.message}</p>

                                {n.kind === 'dead-letter' && (
                                    <button
                                        type="button"
                                        disabled={isSyncing}
                                        onClick={() => void handleRetryDeadLetters()}
                                        className="mt-2.5 w-full min-h-[40px] bg-amber-500 text-white rounded-lg py-2 text-xs font-semibold hover:brightness-105 transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                                    >
                                        <RefreshCw size={14} className={isSyncing ? 'animate-spin' : ''} aria-hidden="true" />
                                        تلاش مجدد همگام‌سازی
                                    </button>
                                )}

                                {n.kind === 'pwa-update' && (
                                    <button
                                        type="button"
                                        onClick={handleUpdate}
                                        className="mt-2.5 w-full min-h-[40px] bg-primary text-on-primary rounded-lg py-2 text-xs font-semibold hover:opacity-95 transition-opacity flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
                                        نصب نسخه جدید
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        );
    };

    if (morphMode) {
        return (
            <div className="relative" ref={dropdownRef}>
                <motion.button
                    type="button"
                    onClick={() => {
                        haptics.selection();
                        setIsOpen((prev) => !prev);
                    }}
                    animate={prefersReducedMotion ? undefined : { scale: isOpen ? 0.9 : 1 }}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.86 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 14, mass: 0.75, restDelta: 0.01 }}
                    aria-expanded={isOpen}
                    aria-haspopup="dialog"
                    className={`w-11 h-11 rounded-full flex items-center justify-center relative cursor-pointer transition-colors duration-150 ${
                        isOpen
                            ? 'bg-primary text-on-primary shadow-sm'
                            : 'hover:bg-surface-container text-[var(--text-secondary)] hover:text-on-surface'
                    } ${buttonClassName}`}
                    aria-label="اعلان‌ها"
                    title="اعلان‌ها"
                >
                    {unreadCount > 0 && (
                        <span className="absolute top-2 right-2 flex h-2.5 w-2.5" aria-hidden="true">
                            <span className="inline-flex rounded-full h-2.5 w-2.5 bg-rose-500 ring-2 ring-[var(--surface-elevated)]" />
                        </span>
                    )}
                    <Bell size={17} className="shrink-0" aria-hidden="true" />
                </motion.button>

                {typeof document !== 'undefined' &&
                    createPortal(
                        <AnimatePresence>
                            {isOpen && (
                                <motion.div
                                    initial={prefersReducedMotion ? false : { opacity: 0 }}
                                    animate={{ opacity: 1 }}
                                    exit={{ opacity: 0 }}
                                    transition={{ duration: 0.2 }}
                                    onClick={() => setIsOpen(false)}
                                    className="fixed inset-0 z-[60] bg-slate-950/30 dark:bg-black/45 overscroll-contain"
                                    dir="rtl"
                                >
                                    <motion.div
                                        ref={portalRef}
                                        role="dialog"
                                        aria-modal="true"
                                        aria-labelledby="notification-morph-heading"
                                        tabIndex={-1}
                                        initial={
                                            prefersReducedMotion
                                                ? false
                                                : { opacity: 0, scale: 0.24, y: -6, borderRadius: 48 }
                                        }
                                        animate={{ opacity: 1, scale: 1, y: 0, borderRadius: 26 }}
                                        exit={
                                            prefersReducedMotion
                                                ? { opacity: 0 }
                                                : {
                                                      opacity: 0,
                                                      scale: 0.22,
                                                      y: -6,
                                                      borderRadius: 48,
                                                      transition: { duration: 0.22, ease: [0.32, 0.72, 0, 1] },
                                                  }
                                        }
                                        transition={{
                                            type: 'spring',
                                            stiffness: 340,
                                            damping: 18,
                                            mass: 0.85,
                                            restDelta: 0.015,
                                            restSpeed: 0.5,
                                        }}
                                        style={{
                                            transformOrigin: '26px 26px',
                                            ...(morphAnchor ? { top: `${morphAnchor.top}px`, left: `${morphAnchor.left}px` } : {}),
                                        }}
                                        onClick={(e) => e.stopPropagation()}
                                        className={`fixed ${
                                            morphAnchor ? '' : 'top-[max(0.625rem,env(safe-area-inset-top,0px))] md:top-3 left-3'
                                        } w-[min(calc(100vw-1.5rem),360px)] rounded-[26px] liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] shadow-2xl overflow-hidden outline-none`}
                                    >
                                        <motion.div
                                            initial={prefersReducedMotion ? false : { opacity: 0 }}
                                            animate={{ opacity: 1 }}
                                            exit={{ opacity: 0 }}
                                            transition={{ duration: 0.16, delay: 0.06 }}
                                        >
                                            <div className="pt-1 ps-3.5 pe-1 pb-2.5 border-b border-[var(--border-subtle)] flex justify-between items-center bg-surface-container-low/90">
                                                <div className="flex items-center gap-2">
                                                    <div className="w-8 h-8 rounded-full bg-primary/12 text-primary flex items-center justify-center">
                                                        <Bell size={15} aria-hidden="true" />
                                                    </div>
                                                    <h3 id="notification-morph-heading" className="font-semibold text-sm text-[var(--text-primary)]">اعلان‌ها</h3>
                                                    {unreadCount > 0 && (
                                                        <span className="text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
                                                            {formatToPersianDigits(unreadCount)} جدید
                                                        </span>
                                                    )}
                                                </div>
                                                <motion.button
                                                    type="button"
                                                    whileTap={prefersReducedMotion ? undefined : { scale: 0.88 }}
                                                    onClick={() => {
                                                        haptics.selection();
                                                        setIsOpen(false);
                                                    }}
                                                    aria-label="بستن اعلان‌ها"
                                                    className="w-11 h-11 rounded-full bg-primary text-on-primary flex items-center justify-center hover:opacity-95 transition-opacity cursor-pointer shrink-0"
                                                >
                                                    <span aria-hidden="true" className="text-lg font-medium leading-none">×</span>
                                                </motion.button>
                                            </div>

                                            <div className="max-h-[58vh] overflow-y-auto custom-scrollbar">
                                                {renderNotificationsBody()}
                                            </div>
                                        </motion.div>
                                    </motion.div>
                                </motion.div>
                            )}
                        </AnimatePresence>,
                        document.body
                    )}
            </div>
        );
    }

    return (
        <div className="relative" ref={dropdownRef}>
            <motion.button
                layout={morphMode ? 'position' : false}
                type="button"
                onClick={() => {
                    haptics.selection();
                    setIsOpen((prev) => !prev);
                }}
                animate={prefersReducedMotion ? undefined : { scale: isOpen && !morphMode ? 1.16 : 1 }}
                whileHover={prefersReducedMotion ? undefined : { scale: isOpen && !morphMode ? 1.16 : 1.05 }}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
                transition={SPRING_SNAPPY}
                aria-expanded={isOpen}
                aria-controls="notification-popover-panel"
                className={`${
                    morphMode && isOpen
                        ? 'h-11 px-3.5 rounded-full gap-2'
                        : 'w-11 h-11 md:w-9 md:h-9 rounded-full'
                } flex items-center justify-center relative cursor-pointer transition-colors ${
                    isOpen
                        ? 'bg-primary text-on-primary shadow-sm'
                        : 'hover:bg-surface-container text-[var(--text-secondary)] hover:text-on-surface'
                } ${buttonClassName}`}
                aria-label="اعلان‌ها"
                title="اعلان‌ها"
            >
                {unreadCount > 0 && (
                    <span className="absolute top-2 right-2 md:top-1.5 md:right-1.5 flex h-2.5 w-2.5" aria-hidden="true">
                        <span className="inline-flex rounded-full h-2.5 w-2.5 bg-rose-500 ring-2 ring-[var(--surface-elevated)]" />
                    </span>
                )}
                <Bell size={18} className="shrink-0" aria-hidden="true" />
                {morphMode && isOpen && (
                    <motion.span
                        initial={prefersReducedMotion ? false : { opacity: 0, width: 0 }}
                        animate={{ opacity: 1, width: 'auto' }}
                        exit={{ opacity: 0, width: 0 }}
                        transition={SPRING_SNAPPY}
                        className="text-xs font-bold whitespace-nowrap overflow-hidden"
                    >
                        اعلان‌ها
                    </motion.span>
                )}
            </motion.button>

            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        id="notification-popover-panel"
                        role="region"
                        aria-labelledby="notification-popover-heading"
                        variants={popoverVariants}
                        initial="hidden"
                        animate="visible"
                        exit="exit"
                        style={{ transformOrigin: 'top left' }}
                        className="absolute top-[calc(100%+0.75rem)] left-0 right-auto w-[min(calc(100vw-1.5rem),21.5rem)] z-[var(--z-popover)] md:top-[calc(100%+0.85rem)] md:left-0 md:w-80 liquid-glass-nav glass-pill-shadow squircle-lg border border-[var(--glass-nav-border)] shadow-2xl overflow-hidden"
                    >
                        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex justify-between items-center bg-[var(--bg-surface-2)]/60">
                            <h3 id="notification-popover-heading" className="font-semibold text-sm text-[var(--text-primary)]">اعلان‌ها</h3>
                            {unreadCount > 0 && (
                                <span className="text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
                                    {formatToPersianDigits(unreadCount)} جدید
                                </span>
                            )}
                        </div>

                        <div className="max-h-[60vh] overflow-y-auto custom-scrollbar">
                            {renderNotificationsBody()}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

