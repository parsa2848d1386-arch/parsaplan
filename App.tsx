import React, { Suspense, useEffect, useRef } from 'react';
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { MotionConfig, LayoutGroup, LazyMotion, domMax } from 'framer-motion';
import { setupPwaAutoUpdater } from './services/pwaManager';
import { setupGlobalHapticListeners } from './utils/haptics';
import { setupGlobalAnimationPauseGate } from './hooks/useAnimationLifecycle';
import { setupAdaptivePerformanceTier } from './utils/performanceTier';
import { isUserOnboarded, markUserOnboarded } from './utils/sessionIsolation';
import { StoreProvider, useStore } from './context/StoreContext';
import { FocusProvider, useOptionalFocus } from './context/FocusContext';
import { useUI, useUIActions } from './context/UIContext';
import Layout from './components/Layout';
import { AppShellSkeleton } from './components/Skeleton';
import { routeImporters, lazyWithRetry } from './utils/routePrefetch';
import ScrollToTop from './components/ScrollToTop';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastContainer, ConfirmModal, LevelUpShowcase, ConfettiContainer } from './components/Feedback';
import { GuestMergeModal } from './components/GuestMergeModal';

// Lazy-loaded global modals (~94 KB saved from initial entry chunk; zero background work when closed)
const FocusTimer = lazyWithRetry(() => import('./components/FocusTimer'));
const MorningPlanningModal = lazyWithRetry(() =>
    import('./components/rituals/MorningPlanningModal').then((m) => ({ default: m.MorningPlanningModal }))
);
const EveningReflectionModal = lazyWithRetry(() =>
    import('./components/rituals/EveningReflectionModal').then((m) => ({ default: m.EveningReflectionModal }))
);

// Lazy Load Pages via shared importers with automatic transient-chunk retry
const Dashboard = lazyWithRetry(routeImporters['/']);
const Subjects = lazyWithRetry(routeImporters['/subjects']);
const Analysis = lazyWithRetry(routeImporters['/analysis']);
const Settings = lazyWithRetry(routeImporters['/settings']);
const Leaderboard = lazyWithRetry(routeImporters['/leaderboard']);
const History = lazyWithRetry(routeImporters['/history']);
const Welcome = lazyWithRetry(routeImporters['/welcome']);
const AIChat = lazyWithRetry(routeImporters['/ai-chat']);
const VisualPlanner = lazyWithRetry(routeImporters['/planner']);

const isAutostartRequested = (): boolean => {
    if (typeof window === 'undefined') return false;
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.get('autostart') === '1') return true;
    const hashQuery = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
    return new URLSearchParams(hashQuery).get('autostart') === '1';
};

const FirstVisitGate: React.FC = () => {
    const { user, userId } = useStore();
    let hasOnboarded = false;
    try {
        if (isAutostartRequested()) {
            markUserOnboarded(userId);
            hasOnboarded = true;
        } else {
            hasOnboarded = isUserOnboarded(userId);
        }
    } catch {
        hasOnboarded = isAutostartRequested();
    }
    if (!user && !hasOnboarded) {
        return <Navigate to="/welcome" replace />;
    }
    return <Layout />;
};

const AppLifecycleEffects: React.FC = () => {
    const focus = useOptionalFocus();
    const { showToast } = useUIActions();
    const focusStatusRef = useRef(focus?.status ?? 'idle');
    focusStatusRef.current = focus?.status ?? 'idle';

    useEffect(() => {
        const cleanupPwa = setupPwaAutoUpdater({
            onUpdateAvailable: (applyUpdate) => {
                if (focusStatusRef.current === 'running') {
                    showToast('نسخه جدید برنامه آماده است.', 'info', {
                        durationMs: 12000,
                        action: {
                            label: 'به‌روزرسانی',
                            onClick: () => {
                                void applyUpdate();
                            },
                        },
                    });
                    return true;
                }
                return false;
            },
        });
        const cleanupHaptics = setupGlobalHapticListeners();
        const cleanupAnimGate = setupGlobalAnimationPauseGate();
        const cleanupPerfTier = setupAdaptivePerformanceTier();
        const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
            console.warn('[IterPlan] Unhandled async rejection:', event.reason);
        };
        window.addEventListener('unhandledrejection', handleUnhandledRejection);

        return () => {
            cleanupPwa();
            cleanupHaptics();
            cleanupAnimGate();
            cleanupPerfTier();
            window.removeEventListener('unhandledrejection', handleUnhandledRejection);
        };
    }, [showToast]);

    return null;
};

const LazyRitualModals: React.FC = () => {
    const { isMorningModalOpen, isEveningModalOpen } = useUI();
    if (!isMorningModalOpen && !isEveningModalOpen) return null;
    return (
        <Suspense fallback={null}>
            {isMorningModalOpen && <MorningPlanningModal />}
            {isEveningModalOpen && <EveningReflectionModal />}
        </Suspense>
    );
};

const LazyFocusTimerHost: React.FC = () => {
    const focus = useOptionalFocus();
    if (!focus?.isTimerOpen) return null;
    return (
        <Suspense fallback={null}>
            <FocusTimer />
        </Suspense>
    );
};

function App() {
    return (
        <LazyMotion features={domMax}>
        <MotionConfig reducedMotion="user">
            <StoreProvider>
                <FocusProvider>
                    <AppLifecycleEffects />
                    <ErrorBoundary>
                        <LayoutGroup id="app-shell-morph">
                        <HashRouter>
                            <ScrollToTop />
                            <Routes>
                                <Route
                                    path="/welcome"
                                    element={
                                        <Suspense fallback={<AppShellSkeleton />}>
                                            <Welcome />
                                        </Suspense>
                                    }
                                />
                                <Route path="/" element={<FirstVisitGate />}>
                                    <Route index element={<Dashboard />} />
                                    <Route path="planner" element={<VisualPlanner />} />
                                    <Route path="subjects" element={<Subjects />} />
                                    <Route path="analysis" element={<Analysis />} />
                                    <Route path="leaderboard" element={<Leaderboard />} />
                                    <Route path="settings" element={<Settings />} />
                                    <Route path="history" element={<History />} />
                                    <Route path="ai-chat" element={<AIChat />} />

                                    <Route path="*" element={<Navigate to="/" replace />} />
                                </Route>
                            </Routes>
                            <CommandPalette />
                            <LazyRitualModals />
                        </HashRouter>
                        </LayoutGroup>
                        <ToastContainer />
                        <ConfirmModal />
                        <GuestMergeModal />
                        <LevelUpShowcase />
                        <ConfettiContainer />
                        <LazyFocusTimerHost />
                    </ErrorBoundary>
                </FocusProvider>
            </StoreProvider>
        </MotionConfig>
        </LazyMotion>
    );
}

export default App;