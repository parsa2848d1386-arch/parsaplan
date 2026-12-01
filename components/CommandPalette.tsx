import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { SPRING_SNAPPY } from '../utils/motionPresets';
import { useStore } from '../context/StoreContext';
import { useFocus } from '../context/FocusContext';
import { useUIActions } from '../context/UIContext';
import { useOverlayHistory } from '../hooks/useOverlayHistory';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { addRecentSearch, removeRecentSearch } from '../utils/designSystemHelpers';
import {
    Search,
    LayoutDashboard,
    CalendarClock,
    BookOpen,
    BarChart2,
    Trophy,
    Bot,
    Settings,
    Timer,
    Sparkles,
    Sunrise,
    MoonStar,
    Moon,
    Play,
    CheckSquare,
    Clock,
    X,
} from 'lucide-react';

type SearchScope = 'all' | 'تسک‌ها' | 'صفحات' | 'ابزار سریع';

interface PaletteAction {
    id: string;
    label: string;
    group: 'صفحات' | 'ابزار سریع' | 'تسک‌ها';
    shortcut?: string;
    icon: React.ElementType;
    run: () => void;
}

const RECENT_SEARCHES_KEY = 'parsaplan_recent_searches_v1';
const RECENT_ACTIONS_KEY = 'parsaplan_recent_actions_v1';

const loadRecentSearches = (): string[] => {
    try {
        const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string').slice(0, 6) : [];
    } catch {
        return [];
    }
};

const loadRecentActionIds = (): string[] => {
    try {
        const raw = localStorage.getItem(RECENT_ACTIONS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string').slice(0, 4) : [];
    } catch {
        return [];
    }
};

export const CommandPalette: React.FC = () => {
    const navigate = useNavigate();
    const {
        tasks,
        toggleTask,
        isCommandPaletteOpen,
        setIsCommandPaletteOpen,
        toggleDarkMode,
    } = useStore();
    const { setIsTimerOpen, startFocusForTask } = useFocus();
    const { setMorningModalOpen, setEveningModalOpen, setBrainDumpOpen } = useUIActions();

    const [query, setQuery] = useState('');
    const deferredQuery = React.useDeferredValue(query);
    const [scope, setScope] = useState<SearchScope>('all');
    const [selectedIdx, setSelectedIdx] = useState(0);
    const [recentSearches, setRecentSearches] = useState<string[]>(loadRecentSearches);
    const [recentActionIds, setRecentActionIds] = useState<string[]>(loadRecentActionIds);

    const closePalette = useCallback(() => {
        setIsCommandPaletteOpen(false);
    }, [setIsCommandPaletteOpen]);

    const dialogRef = useRef<HTMLDivElement>(null);

    // Baymard 2026: Back button closes search overlay
    useOverlayHistory(isCommandPaletteOpen, closePalette, 'command-palette');
    useFocusTrap(dialogRef, {
        isActive: isCommandPaletteOpen,
        onEscape: closePalette,
    });

    const persistRecent = useCallback((next: string[]) => {
        setRecentSearches(next);
        try {
            localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
        } catch {
            // ignore quota errors
        }
    }, []);

    const recordRecentAction = useCallback((actionId: string) => {
        setRecentActionIds((prev) => {
            const next = [actionId, ...prev.filter((id) => id !== actionId)].slice(0, 4);
            try {
                localStorage.setItem(RECENT_ACTIONS_KEY, JSON.stringify(next));
            } catch {
                // ignore quota errors
            }
            return next;
        });
    }, []);

    const handleClearRecentActions = () => {
        setRecentActionIds([]);
        try {
            localStorage.removeItem(RECENT_ACTIONS_KEY);
        } catch {
            // ignore quota errors
        }
    };

    const recordCurrentQuery = useCallback(
        (rawQuery: string) => {
            const next = addRecentSearch(recentSearches, rawQuery);
            if (next !== recentSearches) persistRecent(next);
        },
        [recentSearches, persistRecent]
    );

    const handleDeleteRecent = (term: string) => {
        persistRecent(removeRecentSearch(recentSearches, term));
    };

    const handleClearRecent = () => {
        persistRecent([]);
    };

    // Keyboard shortcuts: Ctrl/Cmd+K + single-key global navigation when outside inputs
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                setIsCommandPaletteOpen(!isCommandPaletteOpen);
                return;
            }
            if (e.key === 'Escape' && isCommandPaletteOpen) {
                setIsCommandPaletteOpen(false);
                return;
            }

            const target = e.target as HTMLElement | null;
            const isTyping =
                target &&
                (target.tagName === 'INPUT' ||
                    target.tagName === 'TEXTAREA' ||
                    target.tagName === 'SELECT' ||
                    target.isContentEditable);
            if (isTyping || e.ctrlKey || e.metaKey || e.altKey || isCommandPaletteOpen) return;

            const key = e.key.toLowerCase();
            if (key === 't') {
                e.preventDefault();
                setIsTimerOpen(true);
            } else if (key === 'b') {
                e.preventDefault();
                setBrainDumpOpen(true);
            } else if (key === 'm') {
                e.preventDefault();
                setMorningModalOpen(true);
            } else if (key === 'e') {
                e.preventDefault();
                setEveningModalOpen(true);
            } else if (key === 'p') {
                e.preventDefault();
                navigate('/planner');
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [
        isCommandPaletteOpen,
        setIsCommandPaletteOpen,
        setIsTimerOpen,
        setBrainDumpOpen,
        setMorningModalOpen,
        setEveningModalOpen,
        navigate,
    ]);

    const { actions, recentActions } = useMemo(() => {
        if (!isCommandPaletteOpen) {
            return { actions: [] as PaletteAction[], recentActions: [] as PaletteAction[] };
        }
        const closeAnd = (id: string, fn: () => void) => () => {
            if (query.trim().length >= 2) {
                recordCurrentQuery(query);
            }
            recordRecentAction(id);
            setIsCommandPaletteOpen(false);
            fn();
        };

        const baseActions: PaletteAction[] = [
            { id: 'act-focus', label: 'باز کردن کرنومتر و اتاق مطالعه', group: 'ابزار سریع', shortcut: 'T', icon: Timer, run: closeAnd('act-focus', () => setIsTimerOpen(true)) },
            { id: 'act-morning', label: 'آیین برنامه‌ریزی صبحگاهی (MIT)', group: 'ابزار سریع', shortcut: 'M', icon: Sunrise, run: closeAnd('act-morning', () => setMorningModalOpen(true)) },
            { id: 'act-evening', label: 'جمع‌بندی شبانه و انتقال معلق‌ها', group: 'ابزار سریع', shortcut: 'E', icon: MoonStar, run: closeAnd('act-evening', () => setEveningModalOpen(true)) },
            { id: 'act-theme', label: 'تغییر حالت شب / روز', group: 'ابزار سریع', icon: Moon, run: closeAnd('act-theme', () => toggleDarkMode()) },

            { id: 'nav-home', label: 'داشبورد اصلی', group: 'صفحات', icon: LayoutDashboard, run: closeAnd('nav-home', () => navigate('/')) },
            { id: 'nav-planner', label: 'تایم‌لاین ۲۴ ساعته و گرید ۱۰ دقیقه‌ای', group: 'صفحات', shortcut: 'P', icon: CalendarClock, run: closeAnd('nav-planner', () => navigate('/planner')) },
            { id: 'nav-subjects', label: 'حوزه‌ها و نماهای چندگانه (جدول / کانبان / آیزنهاور)', group: 'صفحات', icon: BookOpen, run: closeAnd('nav-subjects', () => navigate('/subjects')) },
            { id: 'nav-analysis', label: 'تحلیل عملکرد و هیت‌مپ سالانه', group: 'صفحات', icon: BarChart2, run: closeAnd('nav-analysis', () => navigate('/analysis')) },
            { id: 'nav-lb', label: 'لیگ رقابت و اتاق‌های مطالعه YPT', group: 'صفحات', icon: Trophy, run: closeAnd('nav-lb', () => navigate('/leaderboard')) },
            { id: 'nav-ai', label: 'مشاور هوشمند Gemini AI', group: 'صفحات', icon: Bot, run: closeAnd('nav-ai', () => navigate('/ai-chat')) },
            { id: 'nav-settings', label: 'تنظیمات و پروفایل', group: 'صفحات', icon: Settings, run: closeAnd('nav-settings', () => navigate('/settings')) },
        ];

        const q = deferredQuery.trim().toLowerCase();
        const isDefaultCuratedView = !q && scope === 'all';
        const filteredBase = q
            ? baseActions.filter((a) => a.label.toLowerCase().includes(q))
            : isDefaultCuratedView
              ? baseActions.slice(0, 4)
              : baseActions;

        const matchingTasks: PaletteAction[] = (q
            ? tasks
                  .filter(
                      (t) =>
                          t.topic.toLowerCase().includes(q) ||
                          t.subject.toLowerCase().includes(q) ||
                          t.details.toLowerCase().includes(q)
                  )
                  .slice(0, 8)
            : tasks.filter((t) => !t.isCompleted).slice(0, isDefaultCuratedView ? 4 : 6)
        ).map((t) => ({
            id: `task-focus-${t.id}`,
            label: `شروع تمرکز: ${t.subject} — ${t.topic}`,
            group: 'تسک‌ها' as const,
            icon: t.isCompleted ? CheckSquare : Play,
            run: closeAnd(`task-focus-${t.id}`, () => {
                if (!t.isCompleted) startFocusForTask(t);
                else toggleTask(t.id);
            }),
        }));

        const actionById = new Map<string, PaletteAction>([
            ...baseActions.map((a) => [a.id, a] as const),
            ...matchingTasks.map((a) => [a.id, a] as const),
        ]);
        const resolvedRecent = isDefaultCuratedView
            ? recentActionIds.map((id) => actionById.get(id)).filter((a): a is PaletteAction => Boolean(a))
            : [];

        const combined = [...filteredBase, ...matchingTasks];
        return {
            actions: scope === 'all' ? combined : combined.filter((item) => item.group === scope),
            recentActions: resolvedRecent,
        };
    }, [
        isCommandPaletteOpen,
        deferredQuery,
        scope,
        tasks,
        recentActionIds,
        navigate,
        recordCurrentQuery,
        recordRecentAction,
        setIsCommandPaletteOpen,
        setIsTimerOpen,
        setBrainDumpOpen,
        setMorningModalOpen,
        setEveningModalOpen,
        toggleDarkMode,
        startFocusForTask,
        toggleTask,
    ]);

    useEffect(() => {
        setSelectedIdx(0);
    }, [query, scope, isCommandPaletteOpen]);

    useEffect(() => {
        if (!isCommandPaletteOpen) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = prevOverflow;
        };
    }, [isCommandPaletteOpen]);

    useEffect(() => {
        if (!isCommandPaletteOpen) return;
        const activeId = actions[selectedIdx]?.id;
        if (!activeId) return;
        const opt = document.getElementById(`command-opt-${activeId}`);
        if (opt && typeof opt.scrollIntoView === 'function') {
            opt.scrollIntoView({ block: 'nearest' });
        }
    }, [selectedIdx, isCommandPaletteOpen, actions]);

    const prefersReducedMotion = useReducedMotion();
    const isMobile = useMediaQuery('(max-width: 767px)');
    const [desktopAnchor, setDesktopAnchor] = useState<{ top: number; left: number }>({ top: 12, left: 12 });

    useEffect(() => {
        if (!isCommandPaletteOpen || isMobile || typeof document === 'undefined') return;
        const capsule = document.querySelector('[data-top-left-capsule="desktop"]') as HTMLElement | null;
        if (capsule) {
            const rect = capsule.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                setDesktopAnchor({ top: Math.round(rect.top), left: Math.round(rect.left) });
                return;
            }
        }
        setDesktopAnchor({ top: 12, left: 12 });
    }, [isCommandPaletteOpen, isMobile]);

    if (typeof document === 'undefined') return null;

    const scopes: { id: SearchScope; label: string }[] = [
        { id: 'all', label: 'همه' },
        { id: 'تسک‌ها', label: 'تسک‌ها' },
        { id: 'صفحات', label: 'صفحات' },
        { id: 'ابزار سریع', label: 'ابزار سریع' },
    ];

    const handleInputKeyDown = (e: React.KeyboardEvent) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIdx((i) => Math.min(Math.max(0, actions.length - 1), i + 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIdx((i) => Math.max(0, i - 1));
        } else if (e.key === 'Enter' && actions[selectedIdx]) {
            e.preventDefault();
            actions[selectedIdx].run();
        }
    };

    return createPortal(
        <AnimatePresence>
            {isCommandPaletteOpen && (
                <motion.div
                    role="dialog"
                    aria-modal="true"
                    aria-label="جستجوی سریع و دستورات"
                    dir="rtl"
                    initial={prefersReducedMotion ? false : { opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.2, ease: 'easeInOut' }}
                    className={`fixed inset-0 z-[60] bg-slate-950/30 dark:bg-black/50 overscroll-contain ${
                        isMobile ? 'flex items-start justify-center pt-[max(0.625rem,env(safe-area-inset-top,0px))] px-3' : ''
                    }`}
                    onClick={closePalette}
                >
                    <motion.div
                        ref={dialogRef}
                        tabIndex={-1}
                        onClick={(e) => e.stopPropagation()}
                        initial={
                            prefersReducedMotion
                                ? false
                                : { opacity: 0, scale: 0.14, y: 0, borderRadius: 48 }
                        }
                        animate={{ opacity: 1, scale: 1, y: 0, borderRadius: 24 }}
                        exit={
                            prefersReducedMotion
                                ? { opacity: 0 }
                                : {
                                      opacity: 0,
                                      scale: 0.14,
                                      y: 0,
                                      borderRadius: 48,
                                      transition: { duration: 0.2, ease: [0.32, 0.72, 0, 1] },
                                  }
                        }
                        transition={{ type: 'spring', stiffness: 350, damping: 20, mass: 0.82, restDelta: 0.015, restSpeed: 0.5 }}
                        style={{
                            transformOrigin: '72px 26px',
                            ...(!isMobile ? { top: `${desktopAnchor.top}px`, left: `${desktopAnchor.left}px` } : {}),
                        }}
                        className={`${
                            isMobile
                                ? 'w-full max-w-xl'
                                : 'fixed w-[min(calc(100vw-1.5rem),480px)]'
                        } liquid-glass-nav glass-pill-shadow rounded-[24px] overflow-hidden border border-[var(--glass-nav-border)] shadow-2xl outline-none`}
                    >
                {/* Search Input Row — Circular Close X aligned directly over the top-left capsule on both mobile and desktop */}
                <div className="flex items-center gap-2 pt-1 pb-1.5 ps-3.5 pe-1 border-b border-[var(--border-subtle)]">
                    <Search size={18} className="text-primary shrink-0" aria-hidden="true" />
                    <input
                        autoFocus
                        type="text"
                        inputMode="search"
                        enterKeyHint="go"
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        role="combobox"
                        aria-expanded={true}
                        aria-autocomplete="list"
                        aria-controls="command-palette-listbox"
                        aria-activedescendant={actions[selectedIdx] ? `command-opt-${actions[selectedIdx].id}` : undefined}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={handleInputKeyDown}
                        placeholder="دستور، صفحه یا نام درس و تسک..."
                        aria-label="جستجوی سریع"
                        className="flex-1 bg-transparent outline-none text-base sm:text-sm font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                    />
                    {query && (
                        <button
                            type="button"
                            onClick={() => setQuery('')}
                            aria-label="پاک کردن عبارت جستجو"
                            className="px-2.5 min-h-[34px] flex items-center justify-center rounded-xl text-[11px] font-bold text-[var(--text-secondary)] bg-white/60 dark:bg-white/10 hover:bg-white/85 dark:hover:bg-white/15 transition cursor-pointer shrink-0"
                        >
                            پاک کردن
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={closePalette}
                        aria-label="بستن جستجو"
                        title="بستن جستجو (Esc)"
                        className="w-11 h-11 flex items-center justify-center rounded-full bg-primary text-on-primary shadow-xs hover:brightness-110 active:scale-90 transition cursor-pointer shrink-0"
                    >
                        <X size={17} aria-hidden="true" />
                    </button>
                </div>

                {/* Visible Scope Filter Bar (WWDC26 Search Excellence) */}
                <div className="flex items-center gap-1.5 px-3.5 py-2 border-b border-[var(--border-subtle)] overflow-x-auto no-scrollbar">
                    {scopes.map((item) => {
                        const active = scope === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setScope(item.id)}
                                className={`shrink-0 px-3 min-h-[32px] rounded-full text-xs font-bold transition-colors cursor-pointer ${
                                    active
                                        ? 'bg-primary text-on-primary shadow-xs'
                                        : 'bg-white/60 dark:bg-white/10 text-[var(--text-secondary)] hover:bg-white/85 dark:hover:bg-white/15'
                                }`}
                            >
                                {item.label}
                            </button>
                        );
                    })}
                </div>

                {/* Recently Used Commands Section (Hick's Law >50 items rule) */}
                {!query.trim() && recentActions.length > 0 && (
                    <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)]/50">
                        <div className="flex items-center justify-between mb-1.5 px-1">
                            <span className="text-[11px] font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                                <Clock size={12} strokeWidth={1.75} aria-hidden="true" />
                                اخیراً استفاده‌شده
                            </span>
                            <button
                                type="button"
                                onClick={handleClearRecentActions}
                                className="text-[11px] font-medium text-[var(--text-tertiary)] hover:text-primary cursor-pointer"
                            >
                                پاک کردن
                            </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {recentActions.map((act) => {
                                const Icon = act.icon;
                                return (
                                    <button
                                        key={`recent-${act.id}`}
                                        type="button"
                                        onClick={act.run}
                                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border-subtle)] hover:border-primary/40 text-xs font-medium text-[var(--text-primary)] hover:text-primary transition-colors cursor-pointer max-w-[220px]"
                                    >
                                        <Icon size={13} strokeWidth={1.75} className="shrink-0 text-primary" aria-hidden="true" />
                                        <span className="truncate">{act.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}

                {/* Recent Searches Section (shown when query is empty) */}
                {!query.trim() && recentSearches.length > 0 && (
                    <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-surface-container-low/50 dark:bg-slate-900/40">
                        <div className="flex items-center justify-between mb-2">
                            <span className="text-[11px] font-bold text-[var(--text-muted)] flex items-center gap-1">
                                <Clock size={12} aria-hidden="true" />
                                جستجوهای اخیر
                            </span>
                            <button
                                type="button"
                                onClick={handleClearRecent}
                                className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                            >
                                پاک کردن همه
                            </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {recentSearches.map((term) => (
                                <div
                                    key={term}
                                    className="inline-flex items-center bg-[var(--surface-elevated)] border border-[var(--border-subtle)] rounded-xl overflow-hidden"
                                >
                                    <button
                                        type="button"
                                        onClick={() => setQuery(term)}
                                        className="px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:text-primary transition"
                                    >
                                        {term}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleDeleteRecent(term)}
                                        aria-label={`حذف ${term} از جستجوهای اخیر`}
                                        className="px-1.5 py-1.5 text-[var(--text-muted)] hover:text-rose-500 transition"
                                    >
                                        <X size={12} aria-hidden="true" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Results List */}
                <div
                    id="command-palette-listbox"
                    role="listbox"
                    aria-label="نتایج جستجو و دستورات"
                    className="max-h-[55vh] sm:max-h-96 overflow-y-auto p-2 space-y-1 custom-scrollbar"
                >
                    {actions.length === 0 ? (
                        <div className="text-center py-9 px-4 space-y-3">
                            <p className="text-sm font-bold text-[var(--text-primary)]">
                                نتیجه‌ای برای «{query}» پیدا نشد
                            </p>
                            <p className="text-xs text-[var(--text-muted)]">
                                فیلتر دسته‌بندی را تغییر دهید یا با کلیدواژه کوتاه‌تری جستجو کنید.
                            </p>
                            <div className="flex items-center justify-center gap-2 pt-1">
                                {scope !== 'all' && (
                                    <button
                                        type="button"
                                        onClick={() => setScope('all')}
                                        className="px-3.5 min-h-[38px] rounded-xl bg-primary text-on-primary text-xs font-bold"
                                    >
                                        جستجو در همه بخش‌ها
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => {
                                        setQuery('');
                                        setScope('all');
                                    }}
                                    className="px-3.5 min-h-[38px] rounded-xl bg-surface-container text-[var(--text-primary)] text-xs font-bold"
                                >
                                    پاک کردن جستجو
                                </button>
                            </div>
                        </div>
                    ) : (
                        actions.map((act, idx) => {
                            const Icon = act.icon;
                            const isSelected = idx === selectedIdx;
                            return (
                                <button
                                    key={act.id}
                                    id={`command-opt-${act.id}`}
                                    type="button"
                                    role="option"
                                    aria-selected={isSelected}
                                    onClick={act.run}
                                    onMouseEnter={() => setSelectedIdx(idx)}
                                    className={`w-full flex items-center justify-between px-3 min-h-[44px] py-2 rounded-2xl text-start text-xs transition ${
                                        isSelected
                                            ? 'bg-primary text-on-primary font-bold'
                                            : 'text-[var(--text-primary)] hover:bg-surface-container-low dark:hover:bg-slate-800 font-semibold'
                                    }`}
                                >
                                    <div className="flex items-center gap-2.5 min-w-0">
                                        <Icon size={16} className="shrink-0" aria-hidden="true" />
                                        <span className="truncate">{act.label}</span>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        <span
                                            className={`text-[11px] ${
                                                isSelected ? 'text-white/80' : 'text-[var(--text-muted)]'
                                            }`}
                                        >
                                            {act.group}
                                        </span>
                                        {act.shortcut && (
                                            <span
                                                className={`hidden sm:inline text-[11px] font-mono px-1.5 py-0.5 rounded ${
                                                    isSelected
                                                        ? 'bg-white/20 text-white'
                                                        : 'bg-surface-container text-[var(--text-secondary)]'
                                                }`}
                                            >
                                                {act.shortcut}
                                            </span>
                                        )}
                                    </div>
                                </button>
                            );
                        })
                    )}
                </div>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>,
        document.body
    );
};
