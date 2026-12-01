import React, { useEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useTransform, animate, useReducedMotion } from 'framer-motion';
import { ChevronRight } from 'lucide-react';
import {
    EDGE_SWIPE_EDGE_ZONE_PX,
    SPRING_SHEET,
    resolveEdgeBackSwipe,
} from '../../utils/motionPresets';
import { haptics } from '../../utils/haptics';

interface NativeEdgeBackSwipeProps {
    /** Enable interactive left-edge back swipe (typically mobile & canGoBack) */
    enabled: boolean;
    /** Called after the interactive swipe smoothly finishes sliding off-screen */
    onNavigateBack: () => void;
    children: React.ReactNode;
    className?: string;
}

interface GestureTrackingState {
    pointerId: number | null;
    startX: number;
    startY: number;
    lastX: number;
    lastTime: number;
    velocityX: number;
    active: boolean;
    locked: boolean;
}

/**
 * Native 1:1 Interactive Edge-Back Swipe Container (iOS UINavigationController pop gesture).
 *
 * Dragging rightward from the left screen edge tracks the user's thumb 1:1 in real time
 * with depth shadow, dimmed underlying scrim, and velocity-projected spring commit/cancel.
 */
export const NativeEdgeBackSwipe: React.FC<NativeEdgeBackSwipeProps> = ({
    enabled,
    onNavigateBack,
    children,
    className = '',
}) => {
    const prefersReducedMotion = useReducedMotion();
    const containerRef = useRef<HTMLDivElement>(null);
    const x = useMotionValue(0);
    const [isDraggingEdge, setIsDraggingEdge] = useState(false);

    const onNavigateBackRef = useRef(onNavigateBack);
    onNavigateBackRef.current = onNavigateBack;

    const gestureRef = useRef<GestureTrackingState>({
        pointerId: null,
        startX: 0,
        startY: 0,
        lastX: 0,
        lastTime: 0,
        velocityX: 0,
        active: false,
        locked: false,
    });
    const isCommittingRef = useRef(false);

    const viewportW = typeof window !== 'undefined' ? Math.max(320, window.innerWidth) : 390;

    // Live depth effects linked directly to x (zero React re-renders during drag)
    const backdropOpacity = useTransform(x, [0, viewportW], [0.28, 0]);
    const indicatorOpacity = useTransform(x, [0, 36, 96], [0, 0.9, 1]);
    const indicatorScale = useTransform(x, [0, 88], [0.72, 1]);
    const indicatorX = useTransform(x, [0, viewportW], [-18, 20]);

    // Reset x whenever route changes or gesture is disabled
    useEffect(() => {
        if (!enabled && !isCommittingRef.current) {
            x.set(0);
            setIsDraggingEdge(false);
        }
    }, [enabled, x]);

    useEffect(() => {
        const el = containerRef.current;
        if (!el || !enabled || prefersReducedMotion) return;

        const resetGesture = () => {
            gestureRef.current.active = false;
            gestureRef.current.locked = false;
            gestureRef.current.pointerId = null;
        };

        const finishGesture = (cancelled: boolean) => {
            const g = gestureRef.current;
            const wasLocked = g.locked;
            const vx = g.velocityX;
            resetGesture();

            if (!wasLocked) return;

            const currentX = x.get();
            const width = typeof window !== 'undefined' ? Math.max(320, window.innerWidth) : 390;
            const decision = cancelled
                ? 'cancel'
                : resolveEdgeBackSwipe(currentX, vx, width);

            if (decision === 'commit') {
                isCommittingRef.current = true;
                haptics.light();
                animate(x, width, {
                    type: 'spring',
                    stiffness: 380,
                    damping: 36,
                    mass: 0.9,
                    velocity: Math.max(vx, 320),
                }).then(() => {
                    onNavigateBackRef.current();
                    requestAnimationFrame(() => {
                        x.set(0);
                        isCommittingRef.current = false;
                        setIsDraggingEdge(false);
                    });
                });
            } else {
                animate(x, 0, {
                    ...SPRING_SHEET,
                    velocity: vx,
                }).then(() => {
                    setIsDraggingEdge(false);
                });
            }
        };

        const startAt = (clientX: number, clientY: number, pointerId: number | null) => {
            if (isCommittingRef.current) return;
            // Ignore drags starting inside open modals/dialogs or horizontal scroll/range inputs
            if (clientX > EDGE_SWIPE_EDGE_ZONE_PX) return;

            const now = performance.now();
            gestureRef.current = {
                pointerId,
                startX: clientX,
                startY: clientY,
                lastX: clientX,
                lastTime: now,
                velocityX: 0,
                active: true,
                locked: false,
            };
        };

        const moveAt = (clientX: number, clientY: number, preventDefault?: () => void) => {
            const g = gestureRef.current;
            if (!g.active) return;

            const dx = clientX - g.startX;
            const dy = clientY - g.startY;

            if (!g.locked) {
                // Vertical scroll intent wins cleanly
                if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.1) {
                    resetGesture();
                    return;
                }
                // Dragging leftward (away from back direction) cancels immediately
                if (dx < -8) {
                    resetGesture();
                    return;
                }
                // Horizontal rightward drag from left edge locks 1:1 tracking
                if (dx > 8 && dx > Math.abs(dy) * 1.15) {
                    g.locked = true;
                    setIsDraggingEdge(true);
                    haptics.selection();
                    // Dismiss virtual keyboard cleanly if focused
                    const activeEl = document.activeElement as HTMLElement | null;
                    if (activeEl && typeof activeEl.blur === 'function' && activeEl.tagName !== 'BODY') {
                        activeEl.blur();
                    }
                } else {
                    return;
                }
            }

            preventDefault?.();

            const now = performance.now();
            const dt = Math.max(8, now - g.lastTime) / 1000;
            const instVel = (clientX - g.lastX) / dt;
            g.velocityX = g.velocityX * 0.35 + instVel * 0.65;
            g.lastX = clientX;
            g.lastTime = now;

            const width = typeof window !== 'undefined' ? Math.max(320, window.innerWidth) : 390;
            x.set(Math.max(0, Math.min(width, dx)));
        };

        // Native Touch Events for smooth 1:1 iOS/Android tracking with preventDefault support
        const onTouchStart = (e: TouchEvent) => {
            if (e.touches.length !== 1) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('[role="dialog"], [data-edge-swipe-ignore="true"], input[type="range"]')) {
                return;
            }
            const t = e.touches[0];
            startAt(t.clientX, t.clientY, t.identifier);
        };

        const onTouchMove = (e: TouchEvent) => {
            if (!gestureRef.current.active || e.touches.length !== 1) return;
            const t = e.touches[0];
            moveAt(t.clientX, t.clientY, () => {
                if (e.cancelable) e.preventDefault();
            });
        };

        const onTouchEnd = () => finishGesture(false);
        const onTouchCancel = () => finishGesture(true);

        // Pointer fallback for touch-capable desktop/Playwright pointer emulation
        const onPointerDown = (e: PointerEvent) => {
            if (e.pointerType === 'touch') return; // Handled by native touch listeners above
            if (e.button !== 0) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('[role="dialog"], [data-edge-swipe-ignore="true"], input[type="range"]')) {
                return;
            }
            startAt(e.clientX, e.clientY, e.pointerId);
        };

        const onPointerMove = (e: PointerEvent) => {
            if (e.pointerType === 'touch') return;
            if (!gestureRef.current.active || gestureRef.current.pointerId !== e.pointerId) return;
            moveAt(e.clientX, e.clientY);
        };

        const onPointerUp = (e: PointerEvent) => {
            if (e.pointerType === 'touch') return;
            if (gestureRef.current.pointerId !== e.pointerId) return;
            finishGesture(false);
        };

        const onPointerCancel = (e: PointerEvent) => {
            if (e.pointerType === 'touch') return;
            if (gestureRef.current.pointerId !== e.pointerId) return;
            finishGesture(true);
        };

        el.addEventListener('touchstart', onTouchStart, { passive: true });
        el.addEventListener('touchmove', onTouchMove, { passive: false });
        el.addEventListener('touchend', onTouchEnd, { passive: true });
        el.addEventListener('touchcancel', onTouchCancel, { passive: true });
        el.addEventListener('pointerdown', onPointerDown, { passive: true });
        window.addEventListener('pointermove', onPointerMove, { passive: true });
        window.addEventListener('pointerup', onPointerUp, { passive: true });
        window.addEventListener('pointercancel', onPointerCancel, { passive: true });

        return () => {
            el.removeEventListener('touchstart', onTouchStart);
            el.removeEventListener('touchmove', onTouchMove);
            el.removeEventListener('touchend', onTouchEnd);
            el.removeEventListener('touchcancel', onTouchCancel);
            el.removeEventListener('pointerdown', onPointerDown);
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerCancel);
        };
    }, [enabled, prefersReducedMotion, x]);

    return (
        <div
            ref={containerRef}
            data-edge-back-swipe={enabled ? 'enabled' : 'disabled'}
            className={`relative flex-1 flex flex-col min-w-0 h-full overflow-hidden ${className}`}
        >
            {/* Underlying previous-screen scrim & native edge back-chevron cue */}
            {isDraggingEdge && (
                <>
                    <motion.div
                        aria-hidden="true"
                        style={{ opacity: backdropOpacity }}
                        className="fixed inset-0 z-10 pointer-events-none bg-slate-950"
                    />
                    <motion.div
                        aria-hidden="true"
                        style={{
                            opacity: indicatorOpacity,
                            scale: indicatorScale,
                            x: indicatorX,
                        }}
                        className="fixed left-3 top-1/2 -translate-y-1/2 z-20 pointer-events-none w-10 h-10 rounded-full liquid-glass-nav glass-pill-shadow border border-[var(--glass-nav-border)] flex items-center justify-center text-on-surface dark:text-white"
                    >
                        <ChevronRight size={20} strokeWidth={2.4} />
                    </motion.div>
                </>
            )}

            {/* 1:1 Interactive Sliding Active View */}
            <motion.div
                style={enabled && !prefersReducedMotion ? { x } : undefined}
                className={`relative z-20 flex-1 flex flex-col min-w-0 h-full ${
                    isDraggingEdge
                        ? 'will-change-transform shadow-[-16px_0_38px_-6px_rgba(15,23,42,0.28)] dark:shadow-[-16px_0_42px_-4px_rgba(0,0,0,0.65)]'
                        : ''
                }`}
            >
                {children}
            </motion.div>
        </div>
    );
};

export default NativeEdgeBackSwipe;
