
import React, { useState, useEffect, useRef, useCallback, useMemo, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import {
    motion,
    AnimatePresence,
    LayoutGroup,
    useReducedMotion,
    useDragControls,
    useMotionValue,
    useTransform,
    animate,
    PanInfo,
} from 'framer-motion';
import {
    Home, CalendarClock, BookOpen, Settings, BarChart2, Trophy,
    Search, X, LogIn, LogOut, Sparkles,
    ChevronLeft, ChevronRight, History as HistoryIcon
} from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { lazyWithRetry, prefetchRoute, prefetchCoreRoutesOnIdle } from '../utils/routePrefetch';
const AIChat = lazyWithRetry(() => import('../pages/AIChat'));
import { useProactiveAI } from './AIChat/useProactiveAI';
const AuthModal = lazyWithRetry(() => import('./AuthModal').then(m => ({ default: m.AuthModal })));
const PrintableSchedule = lazyWithRetry(() => import('./PrintableSchedule'));
import { NotificationBell } from './NotificationBell';
import { DynamicIsland } from './DynamicIsland';
import { BrandLogo } from './BrandLogo';
import { DesktopTopHeader } from './layout/DesktopTopHeader';
import { BlobatarBot } from './ui/BlobatarBot';
import { useOptionalFocus } from '../context/FocusContext';
import { ErrorBoundary } from './ErrorBoundary';
import { RouteSkeleton, AIChatSkeleton } from './Skeleton';
import { ArcFlightOverlay, RubberBandScrollContainer } from './ui/MotionPrimitives';
import { formatToPersianDigits } from '../utils';
import { useBioperformance } from '../hooks/useBioperformance';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useOverlayHistory } from '../hooks/useOverlayHistory';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { haptics } from '../utils/haptics';
import { SPRING_SHEET, SPRING_SNAPPY, resolveSheetDetent } from '../utils/motionPresets';
import { NativeEdgeBackSwipe } from './ui/NativeEdgeBackSwipe';
import {
    DEFAULT_AI_PANEL_WIDTH,
    MIN_AI_PANEL_WIDTH,
    clampAiPanelWidthForViewport,
    computeMaxAiPanelWidth,
    isMainPaneCompactForAiPanel,
    shouldAutoCollapseSidebarForAiPanel,
} from '../utils/layoutBounds';

const PAGE_TITLES: Record<string, { title: string; shortTitle?: string; breadcrumb: string; isSubRoute?: boolean }> = {
    '/': { title: 'داشبورد', breadcrumb: 'داشبورد' },
    '/planner': { title: 'برنامه‌ریز بصری ۲۴ ساعته', shortTitle: 'تایم‌لاین ۲۴ ساعته', breadcrumb: 'تایم‌لاین' },
    '/subjects': { title: 'حوزه‌ها و اهداف', shortTitle: 'حوزه‌ها و نماها', breadcrumb: 'حوزه‌ها', isSubRoute: true },
    '/analysis': { title: 'تحلیل و پیشرفت', breadcrumb: 'تحلیل' },
    '/leaderboard': { title: 'لیگ و اتاق مطالعه', shortTitle: 'لیگ و اتاق مطالعه', breadcrumb: 'لیگ' },
    '/settings': { title: 'تنظیمات', breadcrumb: 'تنظیمات' },
    '/history': { title: 'تاریخچه', breadcrumb: 'تاریخچه', isSubRoute: true },
    '/ai-chat': { title: 'دستیار هوشمند', breadcrumb: 'AI', isSubRoute: true },
};

const Layout = () => {
    const prefersReducedMotion = useReducedMotion();
    const aiDragControls = useDragControls();
    const aiSheetY = useMotionValue(0);
    const aiBackdropOpacity = useTransform(aiSheetY, [0, 480], [1, 0]);
    const isAiDismissingRef = useRef(false);
    useProactiveAI();
    useBioperformance();

    const location = useLocation();
    const navigate = useNavigate();
    const navigationType = useNavigationType();
    const isMobile = useMediaQuery('(max-width: 767px)');

    // Track in-app navigation stack so interactive edge-back swipe knows when back navigation is available
    const navHistoryStackRef = useRef<string[]>([location.pathname]);
    const [navHistoryDepth, setNavHistoryDepth] = useState(1);

    useEffect(() => {
        const stack = navHistoryStackRef.current;
        const top = stack[stack.length - 1];
        if (navigationType === 'POP') {
            if (stack.length > 1) {
                stack.pop();
            }
        } else if (navigationType === 'REPLACE') {
            stack[stack.length - 1] = location.pathname;
        } else if (top !== location.pathname) {
            stack.push(location.pathname);
        }
        setNavHistoryDepth(stack.length);
    }, [location.pathname, navigationType]);

    const {
        darkMode, level, xp, currentLevelXp, xpForNextLevel, streakStats,
        cloudStatus,
        sidebarCollapsed, setSidebarCollapsed,
        user, login, register, logout,
        userName, isAiPanelOpen, setIsAiPanelOpen, settings, updateSettings,
        isCommandPaletteOpen, setIsCommandPaletteOpen
    } = useStore();

    const [isSearchExpanded, setIsSearchExpanded] = useState(false);
    const [isProfileChipExpanded, setIsProfileChipExpanded] = useState(false);
    const [isNotificationOpen, setIsNotificationOpen] = useState(false);
    const [isBottomNavCompact, setIsBottomNavCompact] = useState(false);
    const isBottomNavCompactRef = useRef(false);
    isBottomNavCompactRef.current = isBottomNavCompact;
    const profileCapsuleRef = useRef<HTMLDivElement>(null);
    const profileDialogRef = useRef<HTMLDivElement>(null);
    const bottomNavIdleTimerRef = useRef<number | null>(null);
    const lastScrollTopRef = useRef(0);

    const scheduleBottomNavCompact = useCallback(() => {
        if (bottomNavIdleTimerRef.current) {
            window.clearTimeout(bottomNavIdleTimerRef.current);
        }
        bottomNavIdleTimerRef.current = window.setTimeout(() => {
            isBottomNavCompactRef.current = true;
            setIsBottomNavCompact(true);
        }, 3200);
    }, []);

    const expandBottomNav = useCallback(() => {
        if (isBottomNavCompactRef.current) {
            isBottomNavCompactRef.current = false;
            setIsBottomNavCompact(false);
        }
        scheduleBottomNavCompact();
    }, [scheduleBottomNavCompact]);

    useFocusTrap(profileDialogRef, {
        isActive: isProfileChipExpanded,
        onEscape: () => setIsProfileChipExpanded(false),
    });

    useOverlayHistory(isProfileChipExpanded, () => setIsProfileChipExpanded(false), 'profile-bubble');

    useEffect(() => {
        if (!isProfileChipExpanded) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = prevOverflow;
        };
    }, [isProfileChipExpanded]);

    // Preload core route bundles during browser idle so tab switches have zero JS-fetch lag
    useEffect(() => prefetchCoreRoutesOnIdle(), []);

    const [isOnline, setIsOnline] = useState<boolean>(() =>
        typeof navigator !== 'undefined' ? navigator.onLine : true
    );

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

    // Connect full-screen mobile AI drawer to browser Back button (Baymard 2026)
    const closeAiDrawer = useCallback(() => setIsAiPanelOpen(false), [setIsAiPanelOpen]);
    useOverlayHistory(isMobile && isAiPanelOpen, closeAiDrawer, 'ai-drawer');

    useEffect(() => {
        if (!isAiPanelOpen) {
            isAiDismissingRef.current = false;
            aiSheetY.set(0);
        } else {
            isAiDismissingRef.current = false;
            aiSheetY.set(0);
        }
    }, [isAiPanelOpen, aiSheetY]);

    const streakCount = streakStats?.currentStreak ?? 0;
    const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

    const handleTriggerSearch = useCallback(() => {
        haptics.selection();
        setIsSearchExpanded(true);
        setIsCommandPaletteOpen(true);
        window.setTimeout(() => setIsSearchExpanded(false), 260);
    }, [setIsCommandPaletteOpen]);

    const dailyGoalLabel = useMemo(() => {
        const mins = settings?.dailyCapacityMinutes ?? 360;
        const hrs = Math.round((mins / 60) * 10) / 10;
        return `${formatToPersianDigits(hrs)} ساعت`;
    }, [settings?.dailyCapacityMinutes]);

    const [viewportWidth, setViewportWidth] = useState<number>(() =>
        typeof window !== 'undefined' ? window.innerWidth : 1280
    );

    const getMaxAiPanelWidth = useCallback(() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : viewportWidth;
        return computeMaxAiPanelWidth(vw);
    }, [viewportWidth]);

    const [aiPanelWidth, setAiPanelWidth] = useState<number>(() => {
        if (typeof window === 'undefined') return DEFAULT_AI_PANEL_WIDTH;
        try {
            const saved = Number(localStorage.getItem('parsaplan_ai_panel_width'));
            if (Number.isFinite(saved) && saved >= MIN_AI_PANEL_WIDTH) {
                return clampAiPanelWidthForViewport(saved, window.innerWidth);
            }
        } catch {
            // ignore storage errors
        }
        return clampAiPanelWidthForViewport(DEFAULT_AI_PANEL_WIDTH, window.innerWidth);
    });
    const [isResizingAiPanel, setIsResizingAiPanel] = useState(false);
    const sidebarRef = useRef<HTMLDivElement>(null);
    const resizeOriginRef = useRef<{ startX: number; startWidth: number; pointerId: number } | null>(null);
    const previousCompactWidthRef = useRef<number>(DEFAULT_AI_PANEL_WIDTH);
    const wasAutoCollapsedByAiRef = useRef<boolean>(false);

    const clampAiPanelWidth = useCallback((width: number) => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : viewportWidth;
        return clampAiPanelWidthForViewport(width, vw);
    }, [viewportWidth]);

    const persistAiPanelWidth = useCallback((width: number) => {
        try {
            localStorage.setItem('parsaplan_ai_panel_width', String(width));
        } catch {
            // ignore storage errors
        }
    }, []);

    const handleResizerPointerDown = useCallback(
        (e: React.PointerEvent<HTMLDivElement>) => {
            if (isMobile) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            resizeOriginRef.current = {
                startX: e.clientX,
                startWidth: aiPanelWidth,
                pointerId: e.pointerId,
            };
            setIsResizingAiPanel(true);
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
        },
        [aiPanelWidth, isMobile]
    );

    const handleResizerPointerMove = useCallback(
        (e: React.PointerEvent<HTMLDivElement>) => {
            const origin = resizeOriginRef.current;
            if (!origin || origin.pointerId !== e.pointerId) return;
            const isRtl = typeof document === 'undefined' || document.documentElement.dir !== 'ltr';
            const delta = isRtl ? e.clientX - origin.startX : origin.startX - e.clientX;
            setAiPanelWidth(clampAiPanelWidth(origin.startWidth + delta));
        },
        [clampAiPanelWidth]
    );

    const finishResizing = useCallback(
        (e?: React.PointerEvent<HTMLDivElement>) => {
            const origin = resizeOriginRef.current;
            if (!origin) return;
            if (e && e.currentTarget.hasPointerCapture(origin.pointerId)) {
                e.currentTarget.releasePointerCapture(origin.pointerId);
            }
            resizeOriginRef.current = null;
            setIsResizingAiPanel(false);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            setAiPanelWidth((current) => {
                persistAiPanelWidth(current);
                return current;
            });
        },
        [persistAiPanelWidth]
    );

    const handleResetAiPanelWidth = useCallback(() => {
        const resetWidth = clampAiPanelWidth(DEFAULT_AI_PANEL_WIDTH);
        setAiPanelWidth(resetWidth);
        persistAiPanelWidth(resetWidth);
    }, [clampAiPanelWidth, persistAiPanelWidth]);

    const isAiPanelExpanded = aiPanelWidth >= 560;
    const handleToggleAiPanelExpand = useCallback(() => {
        setAiPanelWidth((current) => {
            if (current >= 560) {
                const target = clampAiPanelWidth(
                    previousCompactWidthRef.current < 520 ? previousCompactWidthRef.current : DEFAULT_AI_PANEL_WIDTH
                );
                persistAiPanelWidth(target);
                return target;
            }
            previousCompactWidthRef.current = current;
            const expandedWidth = clampAiPanelWidth(
                typeof window !== 'undefined' ? Math.max(680, window.innerWidth - 520) : 680
            );
            persistAiPanelWidth(expandedWidth);
            return expandedWidth;
        });
    }, [clampAiPanelWidth, persistAiPanelWidth]);

    useEffect(() => {
        const handleWindowResize = () => {
            const nextVw = window.innerWidth;
            setViewportWidth(nextVw);
            setAiPanelWidth((current) => clampAiPanelWidthForViewport(current, nextVw));
        };
        window.addEventListener('resize', handleWindowResize);
        return () => {
            window.removeEventListener('resize', handleWindowResize);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        };
    }, []);

    const isMainPaneCompact = isMainPaneCompactForAiPanel(
        viewportWidth,
        aiPanelWidth,
        isAiPanelOpen,
        isMobile
    );
    const isCompactMobilePane = isMainPaneCompact;
    const showMobileChrome = isMobile || isCompactMobilePane;
    const shouldAutoCollapseSidebar =
        !isCompactMobilePane &&
        shouldAutoCollapseSidebarForAiPanel(viewportWidth, aiPanelWidth, isAiPanelOpen, isMobile);

    useEffect(() => {
        if (!showMobileChrome) {
            setIsBottomNavCompact(false);
            return;
        }
        scheduleBottomNavCompact();
        return () => {
            if (bottomNavIdleTimerRef.current) {
                window.clearTimeout(bottomNavIdleTimerRef.current);
            }
        };
    }, [showMobileChrome, scheduleBottomNavCompact]);

    useEffect(() => {
        if (shouldAutoCollapseSidebar) {
            if (!sidebarCollapsed && !wasAutoCollapsedByAiRef.current) {
                wasAutoCollapsedByAiRef.current = true;
                setSidebarCollapsed(true);
            }
        } else if (wasAutoCollapsedByAiRef.current) {
            wasAutoCollapsedByAiRef.current = false;
            setSidebarCollapsed(false);
        }
    }, [shouldAutoCollapseSidebar, sidebarCollapsed, setSidebarCollapsed]);

    const currentPage = PAGE_TITLES[location.pathname] || PAGE_TITLES['/'];

    useEffect(() => {
        document.title = `${currentPage.title} | IterPlan`;
    }, [currentPage.title]);

    const mainNavItems = [
        { to: '/', icon: Home, label: 'داشبورد جامع' },
        { to: '/planner', icon: CalendarClock, label: 'تایم‌لاین ۲۴ ساعته' },
        { to: '/leaderboard', icon: Trophy, label: 'لیگ و اتاق مطالعه' },
        { to: '/analysis', icon: BarChart2, label: 'تحلیل و پیشرفت' },
        { to: '/subjects', icon: BookOpen, label: 'حوزه‌ها و دروس' },
        { to: '/history', icon: HistoryIcon, label: 'تاریخچه' },
        { to: '/settings', icon: Settings, label: 'تنظیمات و راهنما' },
    ];

    const getDisplayName = () => userName || user?.displayName || user?.email?.split('@')[0] || 'کاربر مهمان';
    const botSeed = userName || user?.displayName || user?.email?.split('@')[0] || 'Parsashz';
    const focusCtx = useOptionalFocus();
    const isFocusRunning = focusCtx?.status === 'running';

    const profileBotAvatar = (
        <BlobatarBot
            seed={botSeed}
            config={settings?.blobatar}
            level={level ?? 1}
            streak={streakCount}
            isFocusRunning={isFocusRunning}
            size="sm"
        />
    );

    const handleToggleAiPanel = () => {
        haptics.selection();
        const nextOpen = !isAiPanelOpen;
        setIsAiPanelOpen(nextOpen);
        if (nextOpen && settings?.hasUnreadAiMessage) {
            updateSettings({ hasUnreadAiMessage: false });
        }
    };

    const scrollCurrentViewToTop = useCallback(() => {
        const behavior: ScrollBehavior = prefersReducedMotion ? 'auto' : 'smooth';
        const mainEl = document.getElementById('main-content');
        let didScroll = false;

        if (mainEl) {
            if (mainEl.scrollTop > 0) {
                didScroll = true;
            }
            if (typeof mainEl.scrollTo === 'function') {
                mainEl.scrollTo({ top: 0, behavior });
            } else {
                mainEl.scrollTop = 0;
            }

            const nestedScrollables = mainEl.querySelectorAll<HTMLElement>(
                '[data-scroll-top-target="true"], .overflow-y-auto'
            );
            nestedScrollables.forEach((el) => {
                if (el.scrollTop > 0) {
                    didScroll = true;
                    if (typeof el.scrollTo === 'function') {
                        el.scrollTo({ top: 0, behavior });
                    } else {
                        el.scrollTop = 0;
                    }
                }
            });
        }

        if (typeof window !== 'undefined' && window.scrollY > 0) {
            didScroll = true;
            if (typeof window.scrollTo === 'function') {
                window.scrollTo({ top: 0, behavior });
            }
        }

        lastScrollTopRef.current = 0;
        expandBottomNav();
        if (didScroll) {
            haptics.light();
        } else {
            haptics.selection();
        }
    }, [prefersReducedMotion, expandBottomNav]);

    const handleMobileBack = useCallback(() => {
        if (isAiPanelOpen) {
            setIsAiPanelOpen(false);
            return;
        }
        if (navHistoryDepth > 1 || window.history.length > 1) {
            navigate(-1);
        } else {
            navigate('/');
        }
    }, [isAiPanelOpen, setIsAiPanelOpen, navHistoryDepth, navigate]);

    const canEdgeSwipeBack =
        isMobile &&
        !isAiPanelOpen &&
        (currentPage.isSubRoute || location.pathname !== '/' || navHistoryDepth > 1);

    return (
        <div data-color-scheme={darkMode ? 'dark' : 'light'} data-dynamic-island-host="true">
            <a
                href="#main-content"
                className="visually-hidden focus:fixed focus:top-3 focus:start-3 focus:z-[var(--z-toast)] focus:px-4 focus:py-2.5 focus:rounded-xl focus:bg-primary focus:text-on-primary focus:font-bold focus:text-sm focus:shadow-lg"
            >
                پرش به محتوای اصلی
            </a>
            <ArcFlightOverlay />
            <Suspense fallback={null}>
                <PrintableSchedule />
            </Suspense>

            <div className="flex h-[100dvh] overflow-hidden no-print bg-[var(--surface-canvas)] text-[var(--text-primary)] text-start" dir="rtl">
                {isAuthModalOpen && (
                    <Suspense fallback={null}>
                        <AuthModal
                            isOpen={isAuthModalOpen}
                            onClose={() => setIsAuthModalOpen(false)}
                            onLogin={async (u, p) => (login ? login(u, p) : false)}
                            onRegister={async (u, p, n) => (register ? register(u, p, n) : false)}
                            isLoading={false}
                        />
                    </Suspense>
                )}

                {/* ====================================================
                    SIDEBAR — CENTERED, COMPACT DESKTOP FLOATING LIQUID GLASS DOCK
                    (Overlays cleanly over middle sections when expanded; zero content shift)
                   ==================================================== */}
                <aside
                    className={`
                        ${isCompactMobilePane ? 'hidden' : 'hidden md:flex'} md:fixed md:inset-y-0 md:right-0 md:z-[45] flex-col items-start justify-center h-full
                        py-3 ps-3 pe-1 gap-2.5 select-none pointer-events-none transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]
                        ${sidebarCollapsed ? 'w-[66px]' : 'w-[212px]'}
                    `}
                >
                    {/* Main Vertical Liquid Glass Navigation Capsule — Invariant height & right-edge anchor so BrandLogo never moves */}
                    <div className="pointer-events-auto w-full flex flex-col liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] rounded-[25px] p-1">
                        {/* Stationary IterPlan Expand/Collapse Toggle Row */}
                        <div className="flex items-center h-[42px] gap-2 shrink-0">
                            <motion.button
                                type="button"
                                data-testid="sidebar-brand-toggle"
                                onClick={() => {
                                    haptics.selection();
                                    wasAutoCollapsedByAiRef.current = false;
                                    setSidebarCollapsed(!sidebarCollapsed);
                                }}
                                whileHover={prefersReducedMotion ? undefined : { scale: 1.05 }}
                                whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
                                title={sidebarCollapsed ? 'باز کردن منو' : 'جمع کردن منو'}
                                aria-label={sidebarCollapsed ? 'باز کردن منو' : 'جمع کردن منو'}
                                aria-expanded={!sidebarCollapsed}
                                className="w-[42px] h-[42px] rounded-full bg-white dark:bg-[#0f172a] border border-[var(--border-subtle)] flex items-center justify-center shadow-xs flex-shrink-0 cursor-pointer"
                            >
                                <BrandLogo size={22} />
                            </motion.button>
                            {!sidebarCollapsed && (
                                <div className="flex flex-col min-w-0 pe-2 leading-tight overflow-hidden">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="text-[14px] text-[var(--text-primary)] font-semibold truncate">
                                            ایترپلان
                                        </span>
                                        <bdi dir="ltr" className="text-[10px] font-semibold tracking-tight text-[var(--text-tertiary)] shrink-0">
                                            Iter
                                        </bdi>
                                    </div>
                                    <span className="text-[11px] text-[var(--text-secondary)] font-normal tabular-nums truncate">
                                        هدف امروز · {dailyGoalLabel}
                                    </span>
                                </div>
                            )}
                        </div>

                        <div
                            className="h-px bg-[var(--border-subtle)] shrink-0 my-1.5 mx-1.5"
                            aria-hidden="true"
                        />

                        {/* Vertical Navigation Links — Fixed icon column keeps every icon stationary during expand/collapse */}
                        <LayoutGroup id="desktop-sidebar-nav">
                            <nav
                                aria-label="منوی اصلی"
                                className="flex flex-col gap-0.5 overflow-visible"
                            >
                                {mainNavItems.map((item) => {
                                    const tipId = `sidebar-tip-${item.to === '/' ? 'home' : item.to.slice(1)}`;
                                    const isSidebarItemActive =
                                        item.to === '/'
                                            ? location.pathname === '/'
                                            : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
                                    return (
                                    <NavLink
                                        key={item.to}
                                        to={item.to}
                                        end={item.to === '/'}
                                        aria-describedby={sidebarCollapsed ? tipId : undefined}
                                        onClick={(e) => {
                                            if (isSidebarItemActive) {
                                                e.preventDefault();
                                                scrollCurrentViewToTop();
                                                return;
                                            }
                                            haptics.selection();
                                        }}
                                        onMouseEnter={() => prefetchRoute(item.to)}
                                        onFocus={() => prefetchRoute(item.to)}
                                        title={sidebarCollapsed ? item.label : undefined}
                                        className={({ isActive }) =>
                                            `group relative flex items-center w-full h-[38px] rounded-full transition-colors duration-150 active:scale-[0.97] text-[13px] ${
                                                isActive
                                                    ? 'text-on-primary-fixed font-semibold'
                                                    : 'text-[var(--text-secondary)] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] hover:text-[var(--text-primary)] font-medium'
                                            }`
                                        }
                                    >
                                        {({ isActive }) => (
                                            <>
                                                {isActive && (
                                                    <motion.span
                                                        layoutId="desktopSidebarActivePill"
                                                        transition={
                                                            prefersReducedMotion
                                                                ? { duration: 0 }
                                                                : { type: 'spring', stiffness: 360, damping: 24, mass: 0.85 }
                                                        }
                                                        aria-hidden="true"
                                                        className="absolute inset-0 rounded-full bg-primary-fixed dark:bg-primary-fixed/90 ring-1 ring-primary/15"
                                                    />
                                                )}
                                                <span className="relative z-10 w-[42px] h-[38px] flex items-center justify-center shrink-0">
                                                    <item.icon
                                                        size={17}
                                                        strokeWidth={isActive ? 1.9 : 1.5}
                                                        aria-hidden="true"
                                                    />
                                                </span>
                                                {!sidebarCollapsed && (
                                                    <span className="relative z-10 truncate pe-3">{item.label}</span>
                                                )}
                                                {/* Desktop Collapsed Hover Glass Tooltip */}
                                                {sidebarCollapsed && (
                                                    <span
                                                        id={tipId}
                                                        role="tooltip"
                                                        className="pointer-events-none opacity-0 translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 group-focus-visible:opacity-100 group-focus-visible:translate-x-0 transition-[opacity,transform] duration-150 absolute end-[calc(100%+0.65rem)] top-1/2 -translate-y-1/2 px-3 py-1.5 rounded-full liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] text-xs font-medium text-[var(--text-primary)] whitespace-nowrap z-50"
                                                    >
                                                        {item.label}
                                                    </span>
                                                )}
                                            </>
                                        )}
                                    </NavLink>
                                    );
                                })}
                            </nav>
                        </LayoutGroup>
                    </div>

                    {/* Separate Floating AI Assistant Orb / Pill — Fixed 50px height in both states */}
                    <motion.button
                        type="button"
                        onClick={handleToggleAiPanel}
                        onPointerEnter={() => prefetchRoute('/ai-chat')}
                        whileHover={prefersReducedMotion ? undefined : { scale: 1.02 }}
                        whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
                        transition={SPRING_SNAPPY}
                        aria-label={isAiPanelOpen ? 'بستن دستیار هوشمند' : 'دستیار هوشمند'}
                        aria-describedby={sidebarCollapsed ? 'sidebar-tip-ai' : undefined}
                        title={isAiPanelOpen ? 'بستن دستیار هوشمند' : 'دستیار هوشمند'}
                        className={`pointer-events-auto group relative shrink-0 h-[50px] rounded-full border flex items-center cursor-pointer transition-[width,background-color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] shadow-sm ${
                            sidebarCollapsed ? 'w-[50px] justify-center' : 'w-full pe-3'
                        } ${
                            isAiPanelOpen
                                ? 'bg-[var(--text-primary)] text-[var(--bg-surface-1)] border-transparent'
                                : 'bg-primary text-on-primary border-primary/20'
                        }`}
                    >
                        <span className="w-[50px] h-[50px] flex items-center justify-center shrink-0">
                            <Sparkles size={18} strokeWidth={1.75} aria-hidden="true" />
                        </span>
                        {!sidebarCollapsed && (
                            <span className="flex-1 flex items-center justify-between gap-2 min-w-0 overflow-hidden">
                                <span className="text-[13px] font-semibold whitespace-nowrap truncate">
                                    {isAiPanelOpen ? 'بستن دستیار' : 'دستیار هوشمند'}
                                </span>
                                <bdi dir="ltr" className="text-[11px] font-medium opacity-80 whitespace-nowrap shrink-0">
                                    {isAiPanelOpen ? 'فعال' : 'AI'}
                                </bdi>
                            </span>
                        )}
                        {!isAiPanelOpen && settings?.hasUnreadAiMessage && (
                            <span className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-rose-500 ring-2 ring-[var(--bg-surface-1)]" aria-hidden="true" />
                        )}
                        {sidebarCollapsed && (
                            <span
                                id="sidebar-tip-ai"
                                role="tooltip"
                                className="pointer-events-none opacity-0 translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 group-focus-visible:opacity-100 group-focus-visible:translate-x-0 transition-[opacity,transform] duration-150 absolute end-[calc(100%+0.65rem)] top-1/2 -translate-y-1/2 px-3 py-1.5 rounded-full liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] text-xs font-medium text-[var(--text-primary)] whitespace-nowrap z-50"
                            >
                                {isAiPanelOpen ? 'بستن دستیار هوشمند' : 'دستیار هوشمند'}
                            </span>
                        )}
                    </motion.button>
                </aside>

                {/* ====================================================
                    MAIN CONTENT
                   ==================================================== */}
                <main
                    data-pane-compact={isMainPaneCompact ? 'true' : undefined}
                    className="flex-1 flex flex-col min-w-0 relative h-full"
                >
                    {!isCompactMobilePane && (
                        <DesktopTopHeader
                            onOpenCommandPalette={handleTriggerSearch}
                            isCommandPaletteOpen={isCommandPaletteOpen}
                            isNotificationOpen={!isMobile && isNotificationOpen}
                            isProfileOpen={isProfileChipExpanded}
                            onToggleProfile={() => setIsProfileChipExpanded((prev) => !prev)}
                            isAuthenticated={Boolean(user)}
                            avatarSlot={profileBotAvatar}
                            isCompactPane={shouldAutoCollapseSidebar}
                            dynamicIslandSlot={
                                !isMobile ? (
                                    <DynamicIsland isOnline={isOnline} cloudStatus={cloudStatus} desktopMode />
                                ) : null
                            }
                            notificationSlot={
                                <NotificationBell
                                    morphMode
                                    isOpenExternal={!isMobile ? isNotificationOpen : false}
                                    onOpenChange={setIsNotificationOpen}
                                />
                            }
                        />
                    )}

                    {/* Mobile Top Floating Capsules — Right: Profile Bubble Trigger, Start-Offset: Dynamic Island (camera-safe), Left: Search + Notifications */}
                    <header
                        data-testid="mobile-top-header"
                        className={`${
                            isCompactMobilePane
                                ? 'flex absolute top-3 inset-x-3'
                                : 'md:hidden fixed top-[max(0.625rem,env(safe-area-inset-top,0px))] inset-x-3 flex'
                        } z-40 pointer-events-none items-center justify-between gap-2`}
                    >
                        {/* Top-Right Floating Capsule: Back + Profile + IterPlan Brand Mark */}
                        <motion.div
                            ref={profileCapsuleRef}
                            animate={
                                prefersReducedMotion
                                    ? undefined
                                    : {
                                          scale: isProfileChipExpanded ? 0.86 : 1,
                                          opacity: isProfileChipExpanded ? 0 : 1,
                                      }
                            }
                            transition={{ type: 'spring', stiffness: 400, damping: 18, mass: 0.75, restDelta: 0.01 }}
                            style={{ transformOrigin: 'top right' }}
                            className="pointer-events-auto flex items-center gap-1 p-1 rounded-full liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] shrink-0"
                        >
                            {currentPage.isSubRoute && (
                                <motion.button
                                    type="button"
                                    onClick={() => {
                                        haptics.selection();
                                        handleMobileBack();
                                    }}
                                    whileTap={prefersReducedMotion ? undefined : { scale: 0.9 }}
                                    transition={SPRING_SNAPPY}
                                    aria-label="بازگشت"
                                    className="w-10 h-10 flex items-center justify-center rounded-full text-on-surface dark:text-white hover:bg-surface-container/80 transition cursor-pointer shrink-0"
                                >
                                    <ChevronRight size={19} aria-hidden="true" />
                                </motion.button>
                            )}

                            <motion.button
                                type="button"
                                data-arc-target="xp-badge"
                                onClick={() => {
                                    haptics.selection();
                                    setIsProfileChipExpanded((prev) => !prev);
                                }}
                                whileHover={prefersReducedMotion ? undefined : { scale: 1.05 }}
                                whileTap={prefersReducedMotion ? undefined : { scale: 0.88 }}
                                transition={{ type: 'spring', stiffness: 420, damping: 16 }}
                                aria-expanded={isProfileChipExpanded}
                                aria-label={user ? `پروفایل ${getDisplayName()}` : 'پروفایل کاربر و ورود'}
                                title={user ? 'حساب کاربری' : 'ورود یا همگام‌سازی ابری'}
                                className="w-10 h-10 rounded-full bg-white/75 dark:bg-white/10 border border-[var(--glass-nav-border)] flex items-center justify-center shadow-xs cursor-pointer shrink-0"
                            >
                                {profileBotAvatar}
                            </motion.button>

                            <motion.button
                                type="button"
                                data-testid="mobile-brand-chip"
                                onClick={() => {
                                    if (location.pathname === '/') {
                                        scrollCurrentViewToTop();
                                    } else {
                                        haptics.selection();
                                        navigate('/');
                                    }
                                }}
                                whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                                transition={SPRING_SNAPPY}
                                aria-label="ایترپلان - صفحه اصلی"
                                title="ایترپلان (IterPlan)"
                                className="h-10 ps-1.5 pe-2.5 rounded-full hover:bg-black/[0.04] dark:hover:bg-white/[0.06] flex items-center gap-1.5 transition cursor-pointer shrink-0"
                            >
                                <span className="w-7 h-7 rounded-full bg-white dark:bg-[#0f172a] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
                                    <BrandLogo size={16} />
                                </span>
                                <span className="text-xs font-semibold text-[var(--text-primary)] whitespace-nowrap">
                                    ایترپلان
                                </span>
                            </motion.button>
                        </motion.div>

                        {/* Top-Right Profile Liquid Glass Bubble Portal — Morphed seamlessly out of Profile icon; Close X lands directly over the icon */}
                        {typeof document !== 'undefined' &&
                            createPortal(
                                <AnimatePresence>
                                    {isProfileChipExpanded && (
                                        <motion.div
                                            initial={prefersReducedMotion ? false : { opacity: 0 }}
                                            animate={{ opacity: 1 }}
                                            exit={{ opacity: 0 }}
                                            transition={{ duration: 0.18 }}
                                            onClick={() => setIsProfileChipExpanded(false)}
                                            className="fixed inset-0 z-[60] bg-slate-950/30 dark:bg-black/45 overscroll-contain"
                                            dir="rtl"
                                        >
                                            <motion.div
                                                ref={profileDialogRef}
                                                role="dialog"
                                                aria-modal="true"
                                                aria-label="منوی حساب کاربری"
                                                tabIndex={-1}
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
                                                transition={{
                                                    type: 'spring',
                                                    stiffness: 350,
                                                    damping: 20,
                                                    mass: 0.82,
                                                    restDelta: 0.015,
                                                    restSpeed: 0.5,
                                                }}
                                                style={{ transformOrigin: 'calc(100% - 26px) 26px' }}
                                                onClick={(e) => e.stopPropagation()}
                                                className="fixed top-[max(0.625rem,env(safe-area-inset-top,0px))] md:top-3 right-3 w-[min(calc(100vw-1.5rem),296px)] rounded-[24px] liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] shadow-2xl overflow-hidden pt-1 ps-1 pe-3 pb-3 space-y-2.5 outline-none"
                                            >
                                                {/* Account Header — Close X sits first on top-right directly aligned over the closed Profile circle */}
                                                <div className="flex items-center gap-2.5">
                                                    <motion.button
                                                        type="button"
                                                        whileTap={prefersReducedMotion ? undefined : { scale: 0.88 }}
                                                        onClick={() => {
                                                            haptics.selection();
                                                            setIsProfileChipExpanded(false);
                                                        }}
                                                        aria-label="بستن منوی حساب"
                                                        className="w-11 h-11 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-xs hover:brightness-110 transition cursor-pointer shrink-0"
                                                    >
                                                        <X size={17} aria-hidden="true" />
                                                    </motion.button>
                                                    <BlobatarBot
                                                        seed={botSeed}
                                                        config={settings?.blobatar}
                                                        level={level ?? 1}
                                                        streak={streakCount}
                                                        isFocusRunning={isFocusRunning}
                                                        size="sm"
                                                    />
                                                    <div className="flex flex-col min-w-0 flex-1">
                                                        <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                                                            {getDisplayName()}
                                                        </span>
                                                        <span className="text-[11px] font-normal text-[var(--text-secondary)] truncate">
                                                            {user ? (user.email || 'حساب ابری متصل') : 'حالت مهمان · ذخیره محلی'}
                                                        </span>
                                                    </div>
                                                </div>

                                                {/* Level & XP Progress */}
                                                <div className="ms-2 rounded-xl bg-[var(--bg-surface-2)]/70 border border-[var(--border-subtle)] p-2.5 space-y-1.5">
                                                    <div className="flex items-center justify-between text-xs font-medium">
                                                        <span className="text-[var(--text-primary)]">
                                                            سطح {formatToPersianDigits(level ?? 1)}
                                                        </span>
                                                        <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                                                            {formatToPersianDigits(xp ?? 0)} <bdi dir="ltr">XP</bdi>
                                                        </span>
                                                    </div>
                                                    {(() => {
                                                        const xpPct = Math.min(
                                                            100,
                                                            Math.round(
                                                                ((currentLevelXp ?? 0) / Math.max(1, xpForNextLevel ?? 100)) * 100
                                                            )
                                                        );
                                                        return (
                                                            <div
                                                                role="progressbar"
                                                                aria-label="پیشرفت سطح"
                                                                aria-valuenow={xpPct}
                                                                aria-valuemin={0}
                                                                aria-valuemax={100}
                                                                className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden"
                                                            >
                                                                <div
                                                                    className="h-full w-full rounded-full bg-primary origin-right ltr:origin-left transition-transform duration-300"
                                                                    style={{ transform: `scaleX(${xpPct / 100})` }}
                                                                />
                                                            </div>
                                                        );
                                                    })()}
                                                </div>

                                                {/* Bubble Actions: Settings + Login/Logout */}
                                                <div className="ms-2 flex flex-col gap-1.5">
                                                    <NavLink
                                                        to="/settings"
                                                        onClick={() => {
                                                            haptics.selection();
                                                            setIsProfileChipExpanded(false);
                                                        }}
                                                        onPointerEnter={() => prefetchRoute('/settings')}
                                                        className="w-full min-h-[40px] px-3 rounded-2xl bg-white/55 dark:bg-white/10 hover:bg-white/75 dark:hover:bg-white/15 text-on-surface dark:text-white text-xs font-bold flex items-center justify-between transition cursor-pointer"
                                                    >
                                                        <span className="flex items-center gap-2">
                                                            <Settings size={15} className="text-primary" aria-hidden="true" />
                                                            تنظیمات
                                                        </span>
                                                        <ChevronLeft size={14} className="opacity-60" aria-hidden="true" />
                                                    </NavLink>

                                                    {user ? (
                                                        <>
                                                            <div className="h-px bg-[var(--border-subtle)] my-0.5" role="separator" />
                                                            <button
                                                                type="button"
                                                                onClick={async () => {
                                                                    haptics.medium();
                                                                    setIsProfileChipExpanded(false);
                                                                    await logout?.();
                                                                }}
                                                                className="w-full min-h-[40px] px-3 rounded-2xl hover:bg-rose-500/12 text-rose-600 dark:text-rose-400 text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer"
                                                            >
                                                                <LogOut size={15} strokeWidth={1.75} aria-hidden="true" />
                                                                <span>خروج از حساب کاربری</span>
                                                            </button>
                                                        </>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                haptics.selection();
                                                                setIsProfileChipExpanded(false);
                                                                setIsAuthModalOpen(true);
                                                            }}
                                                            className="w-full min-h-[40px] px-3 rounded-2xl bg-primary text-on-primary text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer hover:brightness-110"
                                                        >
                                                            <LogIn size={15} aria-hidden="true" />
                                                            <span>ورود / همگام‌سازی ابری</span>
                                                        </button>
                                                    )}
                                                </div>
                                            </motion.div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>,
                                document.body
                            )}

                        {/* Top Dynamic Island Hub — Offset beside Profile pill so dead-center camera/punch-hole stays clear */}
                        <div className="flex-1 flex items-center justify-start ps-1 min-w-0">
                            {showMobileChrome && <DynamicIsland isOnline={isOnline} cloudStatus={cloudStatus} />}
                        </div>

                        {/* Top-Left Floating Capsule: Slightly trimmer Search + Notifications for visual harmony */}
                        <motion.div
                            data-top-left-capsule="mobile"
                            animate={
                                prefersReducedMotion
                                    ? undefined
                                    : {
                                          scale: (showMobileChrome && isNotificationOpen) || (showMobileChrome && isCommandPaletteOpen) ? 0.86 : 1,
                                          opacity: (showMobileChrome && isNotificationOpen) || (showMobileChrome && isCommandPaletteOpen) ? 0 : 1,
                                      }
                            }
                            transition={{ type: 'spring', stiffness: 400, damping: 18, mass: 0.75, restDelta: 0.01 }}
                            style={{ transformOrigin: 'top left' }}
                            className="pointer-events-auto flex items-center gap-0.5 p-1 rounded-full liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] shrink-0"
                        >
                            <motion.button
                                type="button"
                                onClick={handleTriggerSearch}
                                whileHover={prefersReducedMotion ? undefined : { scale: 1.06 }}
                                whileTap={prefersReducedMotion ? undefined : { scale: 0.88 }}
                                transition={{ type: 'spring', stiffness: 420, damping: 18 }}
                                aria-label="جستجو و دستورات"
                                title="جستجو و دستورات"
                                className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors duration-150 cursor-pointer shrink-0 ${
                                    isSearchExpanded || isCommandPaletteOpen
                                        ? 'bg-primary text-on-primary shadow-sm'
                                        : 'text-on-surface-variant dark:text-slate-300 hover:bg-surface-container/70 dark:hover:bg-white/10 hover:text-on-surface dark:hover:text-white'
                                }`}
                            >
                                <Search size={17} className="shrink-0" aria-hidden="true" />
                            </motion.button>

                            <NotificationBell
                                morphMode
                                isOpenExternal={showMobileChrome ? isNotificationOpen : false}
                                onOpenChange={setIsNotificationOpen}
                            />
                        </motion.div>
                    </header>

                    {/* Page Content — Wrapped in 1:1 Interactive Left-Edge Back Swipe on Mobile */}
                    <NativeEdgeBackSwipe
                        enabled={canEdgeSwipeBack}
                        onNavigateBack={handleMobileBack}
                    >
                        <div
                            id="main-content"
                            tabIndex={-1}
                            onScroll={(e) => {
                                if (!showMobileChrome) return;
                                const st = e.currentTarget.scrollTop;
                                if (st > lastScrollTopRef.current + 18 && st > 40) {
                                    if (!isBottomNavCompactRef.current) {
                                        isBottomNavCompactRef.current = true;
                                        setIsBottomNavCompact(true);
                                    }
                                } else if (st < lastScrollTopRef.current - 20 || st < 20) {
                                    if (isBottomNavCompactRef.current) {
                                        expandBottomNav();
                                    }
                                }
                                lastScrollTopRef.current = st;
                            }}
                            className={`flex-1 overflow-y-auto relative custom-scrollbar overflow-x-hidden outline-none bg-[var(--surface-canvas)] ${
                                isCompactMobilePane
                                    ? 'scroll-pt-24 scroll-pb-28'
                                    : 'scroll-pt-24 scroll-pb-28 md:scroll-pt-20 md:scroll-pb-6'
                            }`}
                        >
                            <div className="top-nav-spacer" />
                            <RubberBandScrollContainer
                                scrollContainerId="main-content"
                                className={`main-workspace-shell w-full ${
                                    isCompactMobilePane
                                        ? 'min-h-[calc(100%-4.25rem)] px-0'
                                        : `min-h-[calc(100%-4.25rem)] md:min-h-[calc(100%-4rem)] ${
                                              shouldAutoCollapseSidebar ? 'md:ps-[78px] md:pe-4' : 'md:px-12'
                                          }`
                                }`}
                            >
                                <motion.div
                                    key={location.pathname}
                                    initial={prefersReducedMotion ? false : { opacity: 0.85 }}
                                    animate={{ opacity: 1 }}
                                    transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.12, ease: 'easeOut' }}
                                    className="max-app-container mx-auto w-full min-w-0"
                                >
                                    <ErrorBoundary>
                                        <Suspense fallback={<RouteSkeleton pathname={location.pathname} />}>
                                            <Outlet />
                                        </Suspense>
                                    </ErrorBoundary>
                                    <div className="bottom-nav-spacer md:h-0" />
                                </motion.div>
                            </RubberBandScrollContainer>
                        </div>
                    </NativeEdgeBackSwipe>

                    {/* Progressive Top & Bottom Scroll Fade Veils (underneath z-40 floating bars) */}
                    <div aria-hidden="true" className="scroll-edge-fade-top" />
                    <div aria-hidden="true" className="scroll-edge-fade-bottom" />

                    {/* Bottom Nav — Smooth GPU-Fluid Auto-Compacting Liquid Glass Capsule + Edge-Hugged AI Button (Mobile & Compact AI Split Mode) */}
                    <div
                        data-testid="mobile-bottom-nav"
                        className={`${
                            isCompactMobilePane
                                ? 'flex absolute bottom-3 inset-x-3'
                                : 'md:hidden fixed bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] inset-x-3 flex'
                        } z-40 items-center justify-between gap-2.5 pointer-events-none`}
                    >
                        <nav
                            onClick={expandBottomNav}
                            aria-label="منوی موبایل"
                            className={`pointer-events-auto flex-1 min-w-0 rounded-full liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] p-1 transition-[max-width] duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                                isBottomNavCompact ? 'max-w-[184px]' : 'max-w-[calc(100%-4.5rem)] sm:max-w-[344px]'
                            }`}
                        >
                            <LayoutGroup id="mobile-bottom-nav">
                                <div className="flex justify-between items-center gap-0.5 min-w-0">
                                    {[
                                        { to: '/', end: true, icon: Home, label: 'داشبورد' },
                                        { to: '/planner', end: false, icon: CalendarClock, label: 'تایم‌لاین' },
                                        { to: '/analysis', end: false, icon: BarChart2, label: 'تحلیل' },
                                        { to: '/leaderboard', end: false, icon: Trophy, label: 'لیگ' },
                                    ].map((tab) => {
                                        const Icon = tab.icon;
                                        const isTabActive = tab.end
                                            ? location.pathname === tab.to
                                            : location.pathname === tab.to || location.pathname.startsWith(`${tab.to}/`);
                                        return (
                                            <NavLink
                                                key={tab.to}
                                                to={tab.to}
                                                end={tab.end}
                                                onClick={(e) => {
                                                    if (isTabActive) {
                                                        e.preventDefault();
                                                        scrollCurrentViewToTop();
                                                        return;
                                                    }
                                                    haptics.selection();
                                                    expandBottomNav();
                                                }}
                                                onPointerEnter={() => prefetchRoute(tab.to)}
                                                onTouchStart={() => prefetchRoute(tab.to)}
                                                onFocus={() => prefetchRoute(tab.to)}
                                                className={({ isActive }) =>
                                                    `relative min-w-0 flex flex-col items-center justify-center h-[50px] rounded-full transition-[flex,padding] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.95] overflow-hidden ${
                                                        isActive
                                                            ? isBottomNavCompact
                                                                ? 'flex-[0.82] px-1 text-on-primary-fixed font-semibold'
                                                                : 'flex-[1.05] px-1.5 text-on-primary-fixed font-semibold'
                                                            : isBottomNavCompact
                                                              ? 'flex-[0.36] px-0 text-[var(--text-secondary)]'
                                                              : 'flex-[0.88] px-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                                                    }`
                                                }
                                            >
                                                {({ isActive }) => (
                                                    <>
                                                        {isActive && (
                                                            <motion.span
                                                                layoutId="mobileBottomNavActivePill"
                                                                transition={
                                                                    prefersReducedMotion
                                                                        ? { duration: 0 }
                                                                        : { type: 'spring', stiffness: 360, damping: 24, mass: 0.85 }
                                                                }
                                                                aria-hidden="true"
                                                                className="absolute inset-y-[3px] inset-x-1 rounded-full bg-primary-fixed dark:bg-primary-fixed/90 ring-1 ring-primary/15"
                                                            />
                                                        )}
                                                        <span className="relative z-10 flex flex-col items-center justify-center gap-0.5 max-w-full">
                                                            <Icon
                                                                size={18}
                                                                strokeWidth={isActive ? 1.9 : 1.5}
                                                                aria-hidden="true"
                                                                className="shrink-0"
                                                            />
                                                            <span
                                                                className={`leading-none truncate max-w-full transition-[opacity,max-height] duration-250 ease-out ${
                                                                    isBottomNavCompact && !isActive
                                                                        ? 'max-h-0 opacity-0 pointer-events-none'
                                                                        : isActive
                                                                          ? 'max-h-4 opacity-100 text-[11px] font-semibold'
                                                                          : 'max-h-4 opacity-85 text-[11px]'
                                                                }`}
                                                            >
                                                                {tab.label}
                                                            </span>
                                                        </span>
                                                    </>
                                                )}
                                            </NavLink>
                                        );
                                    })}
                                </div>
                            </LayoutGroup>
                        </nav>

                        {/* Separate Circular AI Assistant Button — Solid accent, zero glow */}
                        <motion.button
                            layout="position"
                            type="button"
                            onClick={handleToggleAiPanel}
                            onPointerEnter={() => prefetchRoute('/ai-chat')}
                            onTouchStart={() => prefetchRoute('/ai-chat')}
                            whileHover={prefersReducedMotion ? undefined : { scale: 1.03 }}
                            whileTap={prefersReducedMotion ? undefined : { scale: 0.93 }}
                            transition={SPRING_SNAPPY}
                            aria-label={isAiPanelOpen ? 'بستن دستیار هوشمند' : 'دستیار هوشمند'}
                            title="دستیار هوشمند"
                            className={`pointer-events-auto relative w-[58px] h-[58px] rounded-full border flex items-center justify-center shrink-0 cursor-pointer shadow-sm transition-colors duration-150 ${
                                isAiPanelOpen
                                    ? 'bg-[var(--text-primary)] text-[var(--bg-surface-1)] border-transparent'
                                    : 'bg-primary text-on-primary border-primary/20'
                            }`}
                        >
                            <Sparkles size={20} strokeWidth={1.75} aria-hidden="true" />
                            {!isAiPanelOpen && settings?.hasUnreadAiMessage && (
                                <span className="absolute top-3 right-3 w-2 h-2 rounded-full bg-rose-500 ring-2 ring-[var(--bg-surface-1)]" />
                            )}
                        </motion.button>
                    </div>
                </main>

                {/* ====================================================
                    AI PANEL (Docked side panel on desktop, full sheet on mobile)
                   ==================================================== */}
                <AnimatePresence>
                    {isAiPanelOpen && (
                        <>
                            {/* Desktop Interactive Resize Handle (Drag or Arrow Keys, Double-Click to Reset) */}
                            <div
                                role="separator"
                                aria-orientation="vertical"
                                aria-label="تغییر عرض پنل دستیار هوشمند"
                                aria-valuenow={aiPanelWidth}
                                aria-valuemin={MIN_AI_PANEL_WIDTH}
                                aria-valuemax={getMaxAiPanelWidth()}
                                tabIndex={0}
                                title="برای تغییر عرض بکشید (دوبار کلیک برای بازنشانی)"
                                onPointerDown={handleResizerPointerDown}
                                onPointerMove={handleResizerPointerMove}
                                onPointerUp={finishResizing}
                                onPointerCancel={finishResizing}
                                onDoubleClick={handleResetAiPanelWidth}
                                onKeyDown={(e) => {
                                    const isRtl = typeof document === 'undefined' || document.documentElement.dir !== 'ltr';
                                    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                                        e.preventDefault();
                                        const step = e.shiftKey ? 48 : 24;
                                        const grow = isRtl ? e.key === 'ArrowRight' : e.key === 'ArrowLeft';
                                        setAiPanelWidth((w) => {
                                            const next = clampAiPanelWidth(grow ? w + step : w - step);
                                            persistAiPanelWidth(next);
                                            return next;
                                        });
                                    } else if (e.key === 'Home') {
                                        e.preventDefault();
                                        const next = clampAiPanelWidth(MIN_AI_PANEL_WIDTH);
                                        setAiPanelWidth(next);
                                        persistAiPanelWidth(next);
                                    } else if (e.key === 'End') {
                                        e.preventDefault();
                                        const next = getMaxAiPanelWidth();
                                        setAiPanelWidth(next);
                                        persistAiPanelWidth(next);
                                    }
                                }}
                                className={`hidden md:flex w-3 -mx-1 my-3 cursor-col-resize z-40 transition-colors items-center justify-center group outline-none select-none touch-none ${
                                    isResizingAiPanel ? 'bg-primary/15' : 'bg-transparent hover:bg-primary/10 focus-visible:bg-primary/20'
                                }`}
                            >
                                <div
                                    className={`w-1 h-12 rounded-full transition-[transform,background-color] duration-150 ${
                                        isResizingAiPanel
                                            ? 'scale-y-[1.67] bg-primary shadow-xs'
                                            : 'bg-[var(--border-strong)]/75 group-hover:scale-y-[1.33] group-hover:bg-primary group-focus-visible:bg-primary'
                                    }`}
                                />
                            </div>

                            {isMobile && (
                                <motion.div
                                    aria-hidden="true"
                                    initial={prefersReducedMotion ? false : { opacity: 0 }}
                                    animate={{ opacity: 1 }}
                                    exit={{ opacity: 0 }}
                                    style={!prefersReducedMotion ? { opacity: aiBackdropOpacity } : undefined}
                                    onClick={() => setIsAiPanelOpen(false)}
                                    className="fixed inset-0 z-[54] bg-slate-950/62 dark:bg-black/74 md:hidden"
                                />
                            )}

                            <motion.aside
                                ref={sidebarRef}
                                aria-label="دستیار هوشمند"
                                initial={
                                    prefersReducedMotion
                                        ? false
                                        : isMobile
                                          ? { y: '100%' }
                                          : { opacity: 0, x: 40 }
                                }
                                animate={isMobile ? { y: 0 } : { opacity: 1, x: 0 }}
                                exit={
                                    prefersReducedMotion
                                        ? { opacity: 0 }
                                        : isMobile
                                          ? { y: '100%', transition: { type: 'spring', stiffness: 380, damping: 38 } }
                                          : { opacity: 0, x: 40 }
                                }
                                transition={prefersReducedMotion ? { duration: 0 } : SPRING_SHEET}
                                drag={isMobile && !prefersReducedMotion ? 'y' : false}
                                dragControls={aiDragControls}
                                dragListener={false}
                                dragConstraints={isMobile ? { top: 0 } : undefined}
                                dragElastic={isMobile ? { top: 0.06, bottom: 0 } : undefined}
                                dragMomentum={false}
                                onDragEnd={(_e: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
                                    if (!isMobile || isAiDismissingRef.current) return;
                                    const sheetHeight =
                                        sidebarRef.current?.offsetHeight ||
                                        (typeof window !== 'undefined' ? window.innerHeight : 720);
                                    const result = resolveSheetDetent({
                                        currentY: Math.max(0, aiSheetY.get()),
                                        velocityY: info.velocity.y,
                                        sheetHeight,
                                        detents: ['medium', 'large'],
                                    });
                                    if (result.action === 'dismiss') {
                                        isAiDismissingRef.current = true;
                                        haptics.selection();
                                        animate(aiSheetY, result.targetY, {
                                            type: 'spring',
                                            stiffness: 380,
                                            damping: 36,
                                            velocity: Math.max(info.velocity.y, 260),
                                        }).then(() => {
                                            isAiDismissingRef.current = false;
                                            setIsAiPanelOpen(false);
                                        });
                                    } else {
                                        haptics.selection();
                                        animate(aiSheetY, result.targetY, {
                                            ...SPRING_SHEET,
                                            velocity: info.velocity.y,
                                        });
                                    }
                                }}
                                className={
                                    isMobile
                                        ? 'fixed inset-x-0 bottom-0 top-[max(0.75rem,env(safe-area-inset-top,0px))] z-[55] flex flex-col bg-[var(--surface-elevated)] squircle-sheet border-t border-[var(--border-subtle)] shadow-2xl overflow-hidden pb-safe'
                                        : `flex-shrink-0 my-3 me-3 h-[calc(100%-1.5rem)] bg-[var(--surface-elevated)] border border-[var(--border-subtle)] squircle-lg shadow-xl overflow-hidden z-30 flex flex-col ${
                                              isResizingAiPanel ? 'transition-none' : 'transition-[width] duration-200 ease-out'
                                          }`
                                }
                                style={{
                                    ...(isMobile && !prefersReducedMotion ? { y: aiSheetY } : {}),
                                    ...(isMobile ? {} : { width: `${aiPanelWidth}px` }),
                                }}
                            >
                                <div
                                    data-native-press="off"
                                    onPointerDown={(e) => {
                                        if (isMobile && !prefersReducedMotion) {
                                            aiDragControls.start(e);
                                        }
                                    }}
                                    className="md:hidden flex justify-center pt-3 pb-1.5 bg-[var(--surface-elevated)] shrink-0 touch-none cursor-grab active:cursor-grabbing"
                                >
                                    <span className="w-10 h-1.5 rounded-full bg-[var(--border-strong)]/90" aria-hidden="true" />
                                </div>
                                <Suspense fallback={<AIChatSkeleton />}>
                                    <AIChat
                                        isWidget={true}
                                        onClose={() => setIsAiPanelOpen(false)}
                                        isExpanded={isAiPanelExpanded}
                                        onToggleExpand={handleToggleAiPanelExpand}
                                        panelWidth={aiPanelWidth}
                                    />
                                </Suspense>
                            </motion.aside>
                        </>
                    )}
                </AnimatePresence>
            </div>
        </div>
    );
};

export default Layout;
